// Demo mode: a fake API that runs in the browser, so the panel can be tried without a server.
// Built only when VITE_DEMO=true (`pnpm build:demo`); the normal build never includes this file.
//
// Deployments are played back on a clock: each one has a script of log lines with times, and
// its status follows from how long ago it started. Nothing really runs.
//
// The demo validates with the server's own zod schemas. This file is loaded lazily and only in
// the demo build, so zod never reaches the normal panel bundle.
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import {
  accessSettingsSchema,
  applicationInputSchema,
  applicationUpdateSchema,
  databaseInputSchema,
  databaseLinkSchema,
  domainInputSchema,
  domainUpdateSchema,
  envVarsSchema,
  passwordChangeSchema,
  type ActivityEntry,
  type ApiError,
  type Application,
  type AppStatus,
  type AppVar,
  type DatabaseEngine,
  type Deployment,
  type Domain,
  type GitProvider,
  type GitRepo,
  type Incident,
  type LinkedVariable,
  type ManagedDatabase,
  type MetricPoint,
  type MonitoredService,
  type MonitorRange,
  type ServiceLogs,
  type Overview,
  type Project,
  type PublicUser,
  type SecurityOverview,
  type SessionInfo,
  type SharedVar,
} from "@nocap/shared";
import { DATABASE_ENGINES, stackFromImage, type StackId } from "@nocap/shared/catalog";
import { logLevel } from "@nocap/shared/log-level";
import { trafficReport } from "./demo-traffic";
import { type DemoWatch, incidentReport, seedWatch, watchRoutes } from "./demo-monitoring";
import {
  LOG_RANGES,
  type LogRange,
  PROJECT_DESCRIPTION_MAX,
  PROJECT_NAME_MAX,
  canGoBack,
  isPublicVariable,
} from "@nocap/shared/constants";

const STORAGE_KEY = "nocap-demo-v12";

const DEMO_GITHUB: GitProvider = {
  id: "9a000000-0000-4000-8000-000000000001",
  type: "github",
  name: "GitHub · meridian-labs",
  url: "https://github.com/apps/nocap-demo",
  installed: true,
  installUrl: "https://github.com/apps/nocap-demo/installations/new",
  createdAt: new Date(Date.now() - 3 * 86400_000).toISOString(),
};

/** Repositories the sample accounts can see. */
const DEMO_REPOS: Record<string, GitRepo[]> = {
  [DEMO_GITHUB.id]: [
    ["meridian-labs/api", true, 0.6],
    ["meridian-labs/workers", true, 1.8],
    ["meridian-labs/admin", true, 0.4],
    ["meridian-labs/storefront", true, 30],
    ["meridian-labs/marketing-site", false, 72],
    ["meridian-labs/mobile-api", true, 200],
  ].map(([fullName, isPrivate, hours]) => ({
    fullName: String(fullName),
    url: `https://github.com/${fullName}.git`,
    private: Boolean(isPrivate),
    defaultBranch: "main",
    updatedAt: new Date(Date.now() - Number(hours) * 3600_000).toISOString(),
  })),
};

export const DEMO_USER: PublicUser = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Demo User",
  email: "demo@nocap.cloud",
};

type DemoProject = Omit<Project, "applicationCount" | "databaseCount" | "waitingDomains">;
type DemoDatabase = Omit<ManagedDatabase, "projectName" | "links" | "host" | "port"> & {
  password: string;
};
interface DemoLink {
  id: string;
  databaseId: string;
  applicationId: string;
  variable: string;
}

/** How long a new demo database shows as starting. */
const DB_START_MS = 6000;
type DemoApp = Omit<Application, "projectName" | "domains" | "lastDeployment"> & {
  deployToken: string;
};
type DemoDeployment = Omit<Deployment, "applicationName" | "projectId"> & {
  /** Planned outcome, revealed when the script ends. */
  outcome: "running" | "failed";
};

interface DemoVar {
  key: string;
  value: string;
  build?: boolean;
  run?: boolean;
}

export interface DemoState {
  signedIn: boolean;
  projects: DemoProject[];
  apps: DemoApp[];
  deployments: DemoDeployment[];
  databases: DemoDatabase[];
  links: DemoLink[];
  incidents: Incident[];
  watch: DemoWatch;
  domains: Domain[];
  env: Record<string, DemoVar[]>;
  /** Shared variables of each project. */
  sharedVars: Record<string, DemoVar[]>;
  providers: GitProvider[];
  panelUrl: string | null;
  security: Omit<SecurityOverview, "sessions" | "passkeysAvailable"> & { allowed: string[] };
  sessions: SessionInfo[];
  activity: ActivityEntry[];
  /** When the visitor last confirmed, and whether a dangerous action already used it. */
  confirmedAt: number;
  confirmationUnused: boolean;
}

export interface DemoResponse {
  status: number;
  data: unknown;
}

const hoursAgo = (hours: number, now: number) => new Date(now - hours * 3600_000).toISOString();

// ---------------------------------------------------------------- sample data

const P = {
  meridian: "a1111111-1111-4111-8111-111111111111",
  harbor: "b2222222-2222-4222-8222-222222222222",
  lumen: "c3333333-3333-4333-8333-333333333333",
  ops: "d4444444-4444-4444-8444-444444444444",
};

const COMMITS = [
  "Add rate limiting to the public endpoints",
  "Cache report queries for five minutes",
  "Fix timezone in the weekly digest",
  "Upgrade to Node 22",
  "Show build number in the footer",
  "Retry webhook deliveries with backoff",
];

const sha = (seed: number) =>
  Array.from({ length: 40 }, (_, i) => "0123456789abcdef"[(seed * 7 + i * 13) % 16]).join("");

/** Sample projects, apps and a deployment history a visitor sees on the first visit. */
export function seedState(now = Date.now()): DemoState {
  const project = (
    id: string,
    name: string,
    description: string | null,
    created: number,
    updated: number,
  ): DemoProject => ({
    id,
    name,
    description,
    createdAt: hoursAgo(created, now),
    updatedAt: hoursAgo(updated, now),
  });
  const app = (
    id: string,
    projectId: string,
    name: string,
    source: "git" | "image",
    where: string,
    port: number,
    status: AppStatus,
    created: number,
  ): DemoApp => ({
    id,
    projectId,
    name,
    source,
    repoUrl: source === "git" ? where : null,
    branch: "main",
    dockerfilePath: "Dockerfile",
    image: source === "image" ? where : null,
    port,
    healthPath: name === "API server" ? "/health" : "/",
    releaseCommand: null,
    memoryMb: null,
    cpus: null,
    stack: source === "image" ? stackFromImage(where) : null,
    status,
    // Meridian's repositories come through the sample GitHub account and deploy on push.
    gitProvider: where.includes("meridian-labs")
      ? { id: DEMO_GITHUB.id, type: "github", name: DEMO_GITHUB.name }
      : null,
    autoDeploy: where.includes("meridian-labs"),
    deployToken: id.replaceAll("-", "").repeat(2),
    createdAt: hoursAgo(created, now),
    updatedAt: hoursAgo(created, now),
  });

  const apps: DemoApp[] = [
    app(
      "e1000000-0000-4000-8000-000000000001",
      P.meridian,
      "API server",
      "git",
      "https://github.com/meridian-labs/api.git",
      3000,
      "running",
      2,
    ),
    app(
      "e1000000-0000-4000-8000-000000000002",
      P.meridian,
      "Webhook worker",
      "git",
      "https://github.com/meridian-labs/workers.git",
      8080,
      "running",
      2,
    ),
    app(
      "e1000000-0000-4000-8000-000000000003",
      P.meridian,
      "Admin console",
      "git",
      "https://github.com/meridian-labs/admin.git",
      3000,
      "failed",
      1.5,
    ),
    app(
      "e1000000-0000-4000-8000-000000000004",
      P.harbor,
      "Ingest",
      "git",
      "https://github.com/harbor-data/ingest.git",
      4000,
      "running",
      30,
    ),
    app(
      "e1000000-0000-4000-8000-000000000005",
      P.harbor,
      "Dashboards",
      "image",
      "grafana/grafana:11.3.0",
      3000,
      "running",
      28,
    ),
    app(
      "e1000000-0000-4000-8000-000000000006",
      P.lumen,
      "Docs site",
      "image",
      "nginx:1.27-alpine",
      80,
      "running",
      24 * 9,
    ),
  ];

  const domains: Domain[] = [
    ["e1000000-0000-4000-8000-000000000001", "api.meridian.dev"],
    ["e1000000-0000-4000-8000-000000000003", "admin.meridian.dev"],
    ["e1000000-0000-4000-8000-000000000004", "ingest.harbor.io"],
    ["e1000000-0000-4000-8000-000000000005", "dash.harbor.io"],
    ["e1000000-0000-4000-8000-000000000006", "docs.lumen.app"],
  ].map(([applicationId = "", hostname = ""], i) => ({
    id: `f2000000-0000-4000-8000-00000000000${i + 1}`,
    applicationId,
    hostname,
    https: true,
    redirectTo: null,
    checkedAt: hoursAgo(0.5, now),
    pointsHere: true,
    pointsTo: null,
    ipv6: null,
    hasCertificate: true,
    createdAt: hoursAgo(20 - i, now),
  }));
  // Two that are still on their way: one leaves another host, one has no record yet.
  const onTheWay = domains.slice(0, 2).map((live, i): Domain => ({
    ...live,
    id: `f2000000-0000-4000-8000-00000000001${i}`,
    hostname: i === 0 ? "gateway.meridian.dev" : "staff.meridian.dev",
    ...{ pointsHere: false, hasCertificate: false, pointsTo: i === 0 ? "198.51.100.7" : null },
    checkedAt: hoursAgo(0.03, now),
    createdAt: hoursAgo(1, now),
  }));
  domains.push(...onTheWay);

  const deployments: DemoDeployment[] = [];
  let n = 1;
  const past = (
    appId: string,
    hours: number,
    status: DemoDeployment["status"],
    seconds: number,
    error?: string,
  ) => {
    const target = apps.find((a) => a.id === appId);
    const created = now - hours * 3600_000;
    deployments.push({
      id: `d3000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      applicationId: appId,
      status,
      outcome: status === "failed" ? "failed" : "running",
      trigger: n % 3 === 0 ? "manual" : "redeploy",
      commitSha: target?.source === "git" ? sha(n) : null,
      commitMessage: target?.source === "git" ? (COMMITS[n % COMMITS.length] ?? null) : null,
      imageTag:
        target?.source === "image"
          ? target.image
          : `nocap/${appId.slice(0, 8)}:${String(n).padStart(8, "0")}`,
      error: error ?? null,
      startedAt: new Date(created + 1000).toISOString(),
      finishedAt: new Date(created + 1000 + seconds * 1000).toISOString(),
      createdAt: new Date(created).toISOString(),
    });
    n += 1;
  };
  const [api, worker, admin, ingest, dash, docs] = apps.map((a) => a.id) as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  past(docs, 24 * 8, "superseded", 14);
  past(docs, 24 * 2, "running", 12);
  past(dash, 26, "running", 21);
  past(ingest, 29, "superseded", 74);
  past(ingest, 5, "running", 68);
  past(worker, 1.8, "running", 52);
  past(api, 1.9, "superseded", 61);
  past(api, 0.6, "running", 58);
  past(admin, 0.4, "failed", 39, "build failed (exit code 1). See the log for details.");

  // What each sample repository is written in.
  const stacks: Record<string, StackId> = {
    [api]: "nestjs",
    [worker]: "go",
    [admin]: "react",
    [ingest]: "python",
  };
  for (const item of apps) item.stack = stacks[item.id] ?? item.stack;

  const incidents: Incident[] = [
    {
      id: "1c000000-0000-4000-8000-000000000002",
      kind: "deploy_failed",
      targetId: admin,
      projectId: P.meridian,
      title: "Deployment of Admin console failed",
      detail: "build failed (exit code 1). See the log for details.",
      startedAt: hoursAgo(0.4, now),
      resolvedAt: hoursAgo(0.4, now),
    },
    {
      id: "1c000000-0000-4000-8000-000000000001",
      kind: "app_down",
      targetId: ingest,
      projectId: P.harbor,
      title: "Ingest is not answering",
      detail: "No answer on port 4000.",
      startedAt: hoursAgo(5.1, now),
      resolvedAt: hoursAgo(5.03, now),
    },
  ];

  // The API runs its Prisma migrations before each release.
  const apiApp = apps.find((a) => a.id === api);
  if (apiApp) apiApp.releaseCommand = "npx prisma migrate deploy";

  const database = (
    id: string,
    projectId: string,
    name: string,
    engine: DatabaseEngine,
    version: string,
    created: number,
  ): DemoDatabase => ({
    id,
    projectId,
    name,
    engine,
    version,
    status: "running",
    error: null,
    dbName: engine === "redis" ? "0" : "app",
    username: engine === "redis" ? "default" : "nocap",
    password: "demo-" + id.slice(0, 8) + "-not-a-real-password",
    createdAt: hoursAgo(created, now),
    updatedAt: hoursAgo(created, now),
  });
  const databases: DemoDatabase[] = [
    database(
      "a1c0d4e1-0000-4000-8000-000000000001",
      P.meridian,
      "Main database",
      "postgres",
      "17-alpine",
      2,
    ),
    database("a2c0d4e1-0000-4000-8000-000000000002", P.meridian, "Cache", "redis", "7-alpine", 2),
    database(
      "a3c0d4e1-0000-4000-8000-000000000003",
      P.harbor,
      "Events",
      "postgres",
      "16-alpine",
      30,
    ),
  ];
  const links: DemoLink[] = [
    ["a1c0d4e1-0000-4000-8000-000000000001", api, "DATABASE_URL"],
    ["a1c0d4e1-0000-4000-8000-000000000001", worker, "DATABASE_URL"],
    ["a2c0d4e1-0000-4000-8000-000000000002", api, "REDIS_URL"],
    ["a3c0d4e1-0000-4000-8000-000000000003", ingest, "DATABASE_URL"],
    ["a3c0d4e1-0000-4000-8000-000000000003", dash, "GF_DATABASE_URL"],
  ].map(([databaseId = "", applicationId = "", variable = ""], i) => ({
    id: `ab000000-0000-4000-8000-00000000000${i + 1}`,
    databaseId,
    applicationId,
    variable,
  }));

  return {
    signedIn: true,
    projects: [
      project(
        P.meridian,
        "Meridian API",
        "Public REST API, webhook workers and the admin console.",
        2,
        1,
      ),
      project(
        P.harbor,
        "Harbor Analytics",
        "Event ingestion pipeline and reporting dashboards.",
        30,
        5,
      ),
      project(P.lumen, "Lumen Docs", null, 24 * 9, 24 * 2),
      project(
        P.ops,
        "Ops Toolkit",
        "Status page, uptime checks and internal dashboards.",
        24 * 40,
        24 * 20,
      ),
    ],
    apps,
    deployments,
    databases,
    links,
    incidents,
    watch: seedWatch(apps, now),
    domains,
    providers: [DEMO_GITHUB],
    panelUrl: "https://panel.meridian.dev",
    env: {
      [api]: [
        { key: "JWT_SECRET", value: "demo-only-not-a-real-secret" },
        { key: "LOG_LEVEL", value: "info" },
      ],
      [admin]: [
        { key: "NPM_TOKEN", value: "demo-only-not-a-real-token", build: true, run: false },
        { key: "VITE_SUPPORT_URL", value: "https://help.meridian.dev" },
      ],
      [ingest]: [{ key: "KAFKA_BROKERS", value: "kafka:9092" }],
    },
    sharedVars: {
      [P.meridian]: [
        { key: "API_URL", value: "https://api.meridian.dev" },
        { key: "LOG_LEVEL", value: "warn" },
        { key: "SUPPORT_EMAIL", value: "help@meridian.dev" },
      ],
    },
    ...demoSecurity(now),
    confirmedAt: 0,
    confirmationUnused: false,
  };
}

/** The new list of variables. One without a value keeps the value it had. */
function keepValues(
  vars: Array<Omit<DemoVar, "value"> & { value?: string | null }>,
  saved: DemoVar[] = [],
): DemoVar[] {
  const old = new Map(saved.map((v) => [v.key, v.value]));
  return vars
    .map((v) => ({ ...v, value: v.value ?? old.get(v.key) ?? "" }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** The variables of an app without their values, like the server lists them. */
const namesOf = (vars: DemoVar[] = []): AppVar[] =>
  vars.map((v) => ({
    key: v.key,
    value: null,
    build: v.build ?? isPublicVariable(v.key),
    run: v.run ?? true,
  }));

export function loadState(): DemoState {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return JSON.parse(saved) as DemoState;
  } catch {
    // Storage blocked or corrupt: start from the sample data.
  }
  return seedState();
}

function saveState(current: DemoState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // The demo still works for this page view.
  }
}

/** Forget the visitor's changes and start again from the sample data. */
export function resetDemo(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem("nocap-demo"); // the first demo's data
  } catch {
    // Nothing saved.
  }
}

/** A random v4 UUID. crypto.randomUUID only exists on https pages, so build one by hand. */
function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const ok = (data: unknown, status = 200): DemoResponse => ({ status, data });
const fail = (status: number, error: string, fields?: Record<string, string>): DemoResponse => ({
  status,
  data: { error, ...(fields ? { fields } : {}) } satisfies ApiError,
});

type Body = Record<string, unknown> | undefined;

function readProjectInput(body: Body, partial: boolean) {
  const fields: Record<string, string> = {};
  const result: { name?: string; description?: string | null } = {};

  if (!partial || body?.name !== undefined) {
    const name = String(body?.name ?? "").trim();
    if (!name) fields.name = "Give the project a name";
    else if (name.length > PROJECT_NAME_MAX)
      fields.name = `Keep it under ${PROJECT_NAME_MAX} characters`;
    else result.name = name;
  }
  if (!partial || body?.description !== undefined) {
    const description = String(body?.description ?? "").trim();
    if (description.length > PROJECT_DESCRIPTION_MAX)
      fields.description = `Keep it under ${PROJECT_DESCRIPTION_MAX} characters`;
    else result.description = description || null;
  }
  return { fields, result };
}

interface Schema<T> {
  safeParse(
    value: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } };
}

/** Validates with the same schema as the server; returns the data or a 400 response. */
function parse<T>(schema: Schema<T>, body: Body): T | DemoResponse {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) {
    fields[issue.path.map(String).join(".") || "_"] ??= issue.message;
  }
  return fail(400, "Check the highlighted fields", fields);
}
const isResponse = (value: unknown): value is DemoResponse =>
  typeof value === "object" && value !== null && "status" in value && "data" in value;

// ---------------------------------------------------------------- deployment playback

interface Script {
  lines: Array<[number, string]>;
  total: number;
}

function script(
  app: DemoApp,
  d: DemoDeployment,
  domains: string[],
  envCount: number,
  linked: string[],
  shared: string[],
): Script {
  const lines: Array<[number, string]> = [[0, `Deployment ${d.id.slice(0, 8)} of ${app.name}`]];
  let t = 300;
  const add = (gap: number, text: string) => {
    t += gap;
    lines.push([t, text]);
  };
  if (d.trigger === "go_back") {
    add(0, "");
    add(0, `==> Going back to ${d.commitSha?.slice(0, 7) ?? d.imageTag}`);
    add(200, "The image is still here, so nothing is built.");
  } else if (app.source === "image") {
    add(0, "");
    add(0, `==> Pulling ${app.image}`);
    add(
      500,
      `${(app.image ?? "").split(":")[1] ?? "latest"}: Pulling from library/${(app.image ?? "").split(":")[0]}`,
    );
    add(600, "a2318d6c47ec: Pull complete");
    add(700, "4f4fb700ef54: Pull complete");
    add(500, "Digest: sha256:9b4d6d2a1e0c7f3b5a8e2d1c0b9a8f7e6d5c4b3a2918f7e6d5c4b3a29187f6e5");
    add(300, `Status: Downloaded newer image for ${app.image}`);
  } else {
    add(0, "");
    add(0, `==> Cloning ${app.repoUrl} (${app.branch})`);
    add(400, `Cloning into '/app/data/builds/${d.id}'...`);
    add(800, `Commit ${d.commitSha?.slice(0, 7)}: ${d.commitMessage}`);
    add(300, "");
    add(0, `==> Building ${app.dockerfilePath}`);
    add(300, "#1 [internal] load build definition from Dockerfile");
    add(300, "#2 [internal] load metadata for docker.io/library/node:22-alpine");
    add(500, "#3 [1/6] FROM docker.io/library/node:22-alpine@sha256:4f2a1c9e");
    add(500, "#4 [2/6] WORKDIR /app");
    add(400, "#5 [3/6] COPY package.json pnpm-lock.yaml ./");
    add(500, "#6 [4/6] RUN corepack enable && pnpm install --frozen-lockfile");
    add(900, "#6 Packages: +312");
    add(700, "#6 Done in 4.1s");
    add(400, "#7 [5/6] COPY . .");
    add(400, "#8 [6/6] RUN pnpm build");
    if (d.outcome === "failed") {
      add(
        1100,
        "#8 ERROR: src/routes/users.ts(42,7): Property 'role' does not exist on type 'User'.",
      );
      add(
        200,
        '#8 ERROR: process "/bin/sh -c pnpm build" did not complete successfully: exit code: 2',
      );
      add(300, "");
      add(0, "==> Failed: build failed (exit code 1). See the log for details.");
      return { lines, total: t + 200 };
    }
    add(1100, "#8 ✓ built in 2.31s");
    add(400, "#9 exporting to image");
    add(500, `#9 naming to docker.io/nocap/${app.id.slice(0, 8)}:${d.id.slice(0, 8)} done`);
  }
  if (shared.length) add(200, `Shared variables: ${shared.join(", ")}`);
  if (linked.length) add(200, `Linked databases: ${linked.join(", ")}`);
  if (app.releaseCommand && d.trigger === "go_back") {
    add(200, "The release command is not run. The database stays as it is.");
  } else if (app.releaseCommand) {
    add(300, "");
    add(0, `==> Running the release command: ${app.releaseCommand}`);
    if (app.releaseCommand.includes("prisma")) {
      add(600, "Prisma schema loaded from prisma/schema.prisma");
      add(300, 'Datasource "db": PostgreSQL database "app" at "nocap-db-a1c0d4e1:5432"');
      add(700, "2 migrations found in prisma/migrations");
      add(500, "No pending migrations to apply.");
    } else {
      add(900, "Migrations are up to date.");
    }
    add(200, "Release command finished.");
  }
  add(300, "");
  add(0, `==> Starting the container on port ${app.port}`);
  add(
    200,
    domains.length
      ? `Domains: ${domains.map((h) => `https://${h}`).join(", ")}`
      : "No domain yet: add one in Domains to reach the app from the internet.",
  );
  add(200, `Environment variables: ${envCount}`);
  add(300, "");
  add(0, "==> Checking that the app stays up");
  add(2000, "");
  add(0, "==> Done. The app is live.");
  return { lines, total: t + 100 };
}

function scriptFor(state: DemoState, d: DemoDeployment): Script {
  const app = state.apps.find((a) => a.id === d.applicationId);
  if (!app) return { lines: [], total: 0 };
  const hosts = state.domains.filter((x) => x.applicationId === app.id).map((x) => x.hostname);
  const linked = (state.links ?? [])
    .filter((l) => l.applicationId === app.id)
    .map((l) => l.variable);
  const own = (state.env[app.id] ?? []).map((v) => v.key);
  const shared = (state.sharedVars[app.projectId] ?? [])
    .map((v) => v.key)
    .filter((key) => !own.includes(key) && !linked.includes(key));
  return script(app, d, hosts, own.length + linked.length + shared.length, linked, shared);
}

/** Moves every playing deployment forward to `now`. */
function advance(state: DemoState, now: number): void {
  for (const db of state.databases) {
    if (db.status === "starting" && now - new Date(db.updatedAt).getTime() >= DB_START_MS) {
      db.status = "running";
    }
  }
  for (const d of state.deployments) {
    if (d.status !== "queued" && d.status !== "building") continue;
    const started = new Date(d.startedAt ?? d.createdAt).getTime();
    if (now < started) continue;
    const { total } = scriptFor(state, d);
    if (now - started < total) {
      d.status = "building";
      continue;
    }
    d.status = d.outcome;
    d.finishedAt = new Date(started + total).toISOString();
    const app = state.apps.find((a) => a.id === d.applicationId);
    if (d.outcome === "running") {
      for (const other of state.deployments) {
        if (other !== d && other.applicationId === d.applicationId && other.status === "running") {
          other.status = "superseded";
        }
      }
      if (app) app.status = "running";
    } else {
      d.error = "build failed (exit code 1). See the log for details.";
      if (app) {
        const live = state.deployments.some(
          (o) => o.applicationId === app.id && o.status === "running",
        );
        app.status = live ? "running" : "failed";
      }
    }
  }
}

function logText(
  state: DemoState,
  d: DemoDeployment,
  now: number,
): { text: string; done: boolean } {
  const { lines, total } = scriptFor(state, d);
  const started = new Date(d.startedAt ?? d.createdAt).getTime();
  const finished = d.status !== "queued" && d.status !== "building";
  const elapsed = finished ? Infinity : now - started;
  const text = lines
    .filter(([at]) => at <= elapsed)
    .map(([, line]) => `${line}\n`)
    .join("");
  return { text, done: finished || elapsed >= total };
}

// ---------------------------------------------------------------- views

function toDeployment(state: DemoState, d: DemoDeployment): Deployment {
  const app = state.apps.find((a) => a.id === d.applicationId);
  return {
    id: d.id,
    applicationId: d.applicationId,
    applicationName: app?.name ?? "App",
    projectId: app?.projectId ?? "",
    status: d.status,
    trigger: d.trigger,
    commitSha: d.commitSha,
    commitMessage: d.commitMessage,
    imageTag: d.imageTag,
    error: d.error,
    startedAt: d.startedAt,
    finishedAt: d.finishedAt,
    createdAt: d.createdAt,
  };
}

const newest = <T extends { createdAt: string }>(list: T[]) =>
  [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

function toApplication(state: DemoState, app: DemoApp): Application {
  const last = newest(state.deployments.filter((d) => d.applicationId === app.id))[0];
  const rest: Partial<DemoApp> = { ...app };
  delete rest.deployToken; // has its own endpoint, behind a confirmation
  return {
    ...(rest as Omit<DemoApp, "deployToken">),
    projectName: state.projects.find((p) => p.id === app.projectId)?.name ?? "",
    domains: state.domains.filter((d) => d.applicationId === app.id).map((d) => d.hostname),
    lastDeployment: last ? toDeployment(state, last) : null,
  };
}

function toProject(state: DemoState, project: DemoProject): Project {
  return {
    ...project,
    applicationCount: state.apps.filter((a) => a.projectId === project.id).length,
    databaseCount: state.databases.filter((d) => d.projectId === project.id).length,
    waitingDomains: state.domains.filter(
      (d) =>
        !d.pointsHere &&
        state.apps.some((a) => a.id === d.applicationId && a.projectId === project.id),
    ).length,
  };
}

const dbHost = (id: string) => `nocap-db-${id.replaceAll("-", "").slice(0, 8)}`;

function toDatabase(state: DemoState, db: DemoDatabase): ManagedDatabase {
  const rest: Partial<DemoDatabase> = { ...db };
  delete rest.password; // only the connection endpoint returns it
  return {
    ...(rest as Omit<DemoDatabase, "password">),
    projectName: state.projects.find((p) => p.id === db.projectId)?.name ?? "",
    host: dbHost(db.id),
    port: DATABASE_ENGINES[db.engine].port,
    links: state.links
      .filter((l) => l.databaseId === db.id)
      .map((l) => ({
        ...l,
        applicationName: state.apps.find((a) => a.id === l.applicationId)?.name ?? "App",
      })),
  };
}

function connectionUrl(db: DemoDatabase): string {
  const host = dbHost(db.id);
  const auth = `${db.username}:${db.password}`;
  switch (db.engine) {
    case "postgres":
      return `postgresql://${auth}@${host}:5432/${db.dbName}`;
    case "mysql":
    case "mariadb":
      return `mysql://${auth}@${host}:3306/${db.dbName}`;
    case "mongodb":
      return `mongodb://${auth}@${host}:27017/${db.dbName}?authSource=admin`;
    case "redis":
      return `redis://default:${db.password}@${host}:6379/0`;
  }
}

function linkedVariables(state: DemoState, appId: string): LinkedVariable[] {
  return state.links
    .filter((l) => l.applicationId === appId)
    .flatMap((l) => {
      const db = state.databases.find((d) => d.id === l.databaseId);
      return db
        ? [
            {
              linkId: l.id,
              variable: l.variable,
              databaseId: db.id,
              databaseName: db.name,
              engine: db.engine,
            },
          ]
        : [];
    })
    .sort((a, b) => a.variable.localeCompare(b.variable));
}

/** Believable, slowly moving CPU and memory for a service. */
function demoUsage(id: string, kind: "app" | "db", now: number, step = 60_000) {
  const seed = [...id].reduce((sum, c) => sum + c.charCodeAt(0), 0);
  // A slow swing with a smaller, faster one on top, sized to the chart's time step.
  const wave =
    (Math.sin(now / (step * 9) + seed) * 0.75 + Math.sin(now / (step * 2.2) + seed) * 0.25 + 1) / 2;
  const base = kind === "db" ? 60 + (seed % 90) : 70 + (seed % 140);
  return {
    cpu: Math.round((0.3 + wave * (kind === "db" ? 2.5 : 6) + (seed % 3)) * 10) / 10,
    memory: Math.round((base + wave * 12) * 1024 * 1024),
  };
}

function databaseLogs(db: DemoDatabase, now: number): string {
  const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const started = new Date(db.createdAt).getTime();
  const t = (offset: number) => new Date(started + offset).toISOString();
  if (db.engine === "redis") {
    return [
      `${t(1000)} 1:C Redis version=7.4.1, bits=64, started`,
      `${t(1100)} 1:M Server initialized`,
      `${t(1200)} 1:M Ready to accept connections tcp`,
      `${at(12)} 1:M 100 changes in 300 seconds. Saving...`,
      `${at(12)} 1:M Background saving terminated with success`,
    ].join("\n");
  }
  if (db.engine === "postgres") {
    return [
      `${t(1000)} PostgreSQL init process complete; ready for start up.`,
      `${t(1500)} LOG:  starting PostgreSQL ${versionOnly(db.version)} on x86_64-pc-linux-musl`,
      `${t(1600)} LOG:  listening on IPv4 address "0.0.0.0", port 5432`,
      `${t(1700)} LOG:  database system is ready to accept connections`,
      `${at(31)} LOG:  checkpoint starting: time`,
      `${at(31)} LOG:  checkpoint complete: wrote 42 buffers (0.3%)`,
      `${at(1)} LOG:  checkpoint starting: time`,
    ].join("\n");
  }
  return [
    `${t(1000)} Initializing database files`,
    `${t(4000)} Database files initialized`,
    `${t(5000)} ready for connections. port: ${DATABASE_ENGINES[db.engine].port}`,
  ].join("\n");
}

const versionOnly = (version: string) => version.replace(/-alpine$/, "");

function overview(state: DemoState, now: number): Overview {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const wobble = (Math.sin(now / 9000) + 1) / 2;
  const running = state.apps.filter((a) => a.status === "running").length;
  return {
    counts: {
      projects: state.projects.length,
      applications: state.apps.length,
      running,
      failed: state.apps.filter((a) => a.status === "failed").length,
      databases: state.databases.length,
      incidents: state.incidents.filter((i) => !i.resolvedAt).length,
    },
    deploymentsToday: state.deployments.filter((d) => new Date(d.createdAt) >= today).length,
    activity: Array.from({ length: 14 }, (_, i) => {
      const date = new Date(now - (13 - i) * 86_400_000).toISOString().slice(0, 10);
      const real = state.deployments.filter((d) => d.createdAt.startsWith(date));
      // A believable history: a few deploys most days, quieter at weekends.
      const weekday = new Date(date).getUTCDay();
      const sample = weekday === 0 || weekday === 6 ? i % 2 : 2 + ((i * 7) % 5);
      return {
        date,
        total: sample + real.length,
        failed: (i % 5 === 2 ? 1 : 0) + real.filter((d) => d.status === "failed").length,
      };
    }),
    recentDeployments: newest(state.deployments)
      .slice(0, 8)
      .map((d) => toDeployment(state, d)),
    server: {
      hostname: "demo-server",
      platform: "Linux 6.8.0-49-generic",
      cpus: 4,
      load: 0.16 + wobble * 0.14,
      memory: { total: 8 * 1024 ** 3, used: (3.1 + wobble * 0.4) * 1024 ** 3 },
      disk: { total: 80 * 1024 ** 3, used: 31.4 * 1024 ** 3 },
      uptime: 23 * 86400 + 4 * 3600,
    },
    docker: { available: true, version: "27.3.1", containersRunning: running + 3 },
  };
}

function containerLogs(app: DemoApp, now: number): string {
  const paths = [
    "/",
    "/health",
    "/api/v1/orders",
    "/api/v1/users/me",
    "/static/app.js",
    "/api/v1/search?q=report",
  ];
  const lines = [
    `${new Date(now - 3600_000).toISOString()} Listening on 0.0.0.0:${app.port}`,
    `${new Date(now - 3599_000).toISOString()} Connected to the database`,
  ];
  // Each app has its own rhythm, so their lines mix when you read them together.
  const own = [...app.id].reduce((n, c) => n + c.charCodeAt(0), 0) % 40;
  for (let i = 40; i >= 0; i -= 1) {
    const at = new Date(now - i * 47_000 - ((own * 7) % 45) * 1000).toISOString();
    const k = i + own;
    const ms = 3 + ((k * 13) % 40);
    if (k % 23 === 9) {
      lines.push(`${at} WARN slow query on orders, 812ms`);
    } else if (k % 29 === 4) {
      lines.push(`${at} ERROR payment service did not answer in 5s`);
      lines.push(`${at} POST /api/v1/orders 502 5012ms`);
    } else if (k % 6 === 1) {
      lines.push(`${at} POST /api/v1/orders 201 ${ms}ms`);
    } else {
      const path = paths[(k * 7) % paths.length];
      lines.push(`${at} GET ${path} ${k % 17 === 0 ? 404 : 200} ${ms}ms`);
    }
  }
  return lines.join("\n");
}

const LOG_RANGE_MS: Record<LogRange, number> = {
  "15m": 900_000,
  "1h": 3_600_000,
  "24h": 86_400_000,
  "7d": 7 * 86_400_000,
};

function serviceLogs(state: DemoState, query: URLSearchParams, now: number): ServiceLogs {
  const range = LOG_RANGES.find((r) => r === query.get("range")) ?? "15m";
  const project = query.get("project");
  const inProject = (s: { projectId: string }) => !project || s.projectId === project;
  const since = new Date(now - LOG_RANGE_MS[range]).toISOString();
  const sources = [
    ...newest(state.apps)
      .filter(inProject)
      .map((a) => ({
        of: { id: a.id, kind: "app" as const, name: a.name, projectId: a.projectId },
        text: a.status === "running" ? containerLogs(a, now) : "",
      })),
    ...newest(state.databases)
      .filter(inProject)
      .map((d) => ({
        of: { id: d.id, kind: "database" as const, name: d.name, projectId: d.projectId },
        text: d.status === "running" ? databaseLogs(d, now) : "",
      })),
  ];
  const only = query.get("service");
  const level = query.get("level");
  const needle = query.get("search")?.toLowerCase() ?? "";
  return {
    range,
    services: sources.map((s) => s.of),
    lines: sources
      .filter((s) => !only || s.of.id === only)
      .flatMap((s) =>
        s.text
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const space = line.indexOf(" ");
            return { at: line.slice(0, space), service: s.of.id, text: line.slice(space + 1) };
          }),
      )
      .filter(
        (line) =>
          line.at >= since &&
          line.text.toLowerCase().includes(needle) &&
          (!level || logLevel(line.text) === level),
      )
      .sort((a, b) => a.at.localeCompare(b.at)),
    cut: false,
    unread: [],
  };
}

// ---------------------------------------------------------------- monitoring

const RANGES: Record<MonitorRange, { slots: number; ms: number }> = {
  "1h": { slots: 60, ms: 60_000 },
  "24h": { slots: 96, ms: 900_000 },
  "7d": { slots: 84, ms: 7_200_000 },
};
const readRange = (value: string | null): MonitorRange =>
  value === "24h" || value === "7d" ? value : "1h";

function slots(range: MonitorRange, now: number): number[] {
  const { slots: count, ms } = RANGES[range];
  const end = Math.floor(now / ms) * ms;
  return Array.from({ length: count }, (_, i) => end - (count - 1 - i) * ms);
}

function serverPoint(t: number, step: number): MetricPoint {
  const wave = (Math.sin(t / (step * 11)) + Math.sin(t / (step * 2.6)) * 0.4 + 1.4) / 2.8;
  return {
    t,
    cpu: Math.round((14 + wave * 22) * 10) / 10,
    memory: Math.round((3.0 + wave * 0.5) * 1024 ** 3),
  };
}

function servicePoints(id: string, kind: "app" | "db", range: MonitorRange, now: number) {
  return slots(range, now).map((t) => ({ t, ...demoUsage(id, kind, t, RANGES[range].ms) }));
}

/** The sample incident: Ingest missed a few checks about five hours ago. */
const INGEST = "e1000000-0000-4000-8000-000000000004";

function monitoredServices(state: DemoState, range: MonitorRange, now: number): MonitoredService[] {
  const project = (id: string) => state.projects.find((p) => p.id === id)?.name ?? "";
  return [
    ...newest(state.apps).map((a): MonitoredService => {
      const live = a.status === "running";
      const points = live ? servicePoints(a.id, "app", range, now) : [];
      return {
        id: a.id,
        kind: "app",
        name: a.name,
        projectId: a.projectId,
        projectName: project(a.projectId),
        status: a.status,
        stack: a.stack,
        engine: null,
        cpu: points.at(-1)?.cpu ?? null,
        memory: points.at(-1)?.memory ?? null,
        spark: points.map((p) => p.cpu),
        uptime: live ? (a.id === INGEST && range !== "1h" ? 99.72 : 100) : null,
        responseMs: live ? 6 + ([...a.id].reduce((n, c) => n + c.charCodeAt(0), 0) % 40) : null,
      };
    }),
    ...newest(state.databases).map((d): MonitoredService => {
      const points = d.status === "running" ? servicePoints(d.id, "db", range, now) : [];
      return {
        id: d.id,
        kind: "database",
        name: d.name,
        projectId: d.projectId,
        projectName: project(d.projectId),
        status: d.status,
        stack: null,
        engine: d.engine,
        cpu: points.at(-1)?.cpu ?? null,
        memory: points.at(-1)?.memory ?? null,
        spark: points.map((p) => p.cpu),
        uptime: null,
        responseMs: null,
      };
    }),
  ];
}

// ---------------------------------------------------------------- security

function demoSecurity(now: number): Pick<DemoState, "security" | "sessions" | "activity"> {
  const entry = (
    hours: number,
    action: string,
    metadata: Record<string, unknown> | null = null,
    ip = "203.0.113.7",
  ): Omit<ActivityEntry, "seq"> => ({
    id: newId(),
    action,
    user: action === "auth.login_failed" ? null : DEMO_USER.name,
    targetType: null,
    targetId: null,
    metadata,
    ip,
    createdAt: hoursAgo(hours, now),
  });
  const history = [
    entry(0.2, "auth.login", { device: "Chrome on Windows", newDevice: false }),
    entry(3, "env.updated", { name: "API" }),
    entry(3.1, "env.viewed", { name: "API" }),
    entry(9, "auth.login_failed", null, "198.51.100.23"),
    entry(26, "deployment.created", { name: "API" }),
    entry(30, "auth.login", { device: "Safari on iPhone", newDevice: true }, "203.0.113.40"),
    entry(51, "security.passkey_added", { name: "Work laptop" }),
    entry(52, "domain.created", { hostname: "api.meridian.example" }),
    entry(53, "project.created", { name: "Meridian API" }),
    entry(700, "setup.completed"),
  ];
  return {
    security: {
      totpEnabled: false,
      recoveryCodesLeft: 10,
      passkeys: [
        {
          id: newId(),
          name: "Work laptop",
          rpId: "panel.example.com",
          lastUsedAt: hoursAgo(3, now),
          createdAt: hoursAgo(51, now),
        },
      ],
      allowed: [],
    },
    sessions: [
      {
        id: newId(),
        current: true,
        ip: "203.0.113.7",
        device: "Chrome on Windows",
        lastSeenAt: hoursAgo(0, now),
        createdAt: hoursAgo(0.2, now),
      },
      {
        id: newId(),
        current: false,
        ip: "203.0.113.40",
        device: "Safari on iPhone",
        lastSeenAt: hoursAgo(5, now),
        createdAt: hoursAgo(30, now),
      },
    ],
    activity: history.map((item, i) => ({ ...item, seq: history.length - i })),
  };
}

const ID = "/[^/]+$";
/** What the real server asks to confirm: every time, or when the last one is too old. */
const CONFIRM_ONCE = [
  new RegExp(`^DELETE /api/(projects|applications|databases|git-providers|security/passkeys)${ID}`),
  /^PATCH \/api\/settings$/,
  /^POST \/api\/monitoring\/channels$/,
  new RegExp(`^DELETE /api/monitoring/channels${ID}`),
  /^PUT \/api\/security\/(password|access)$/,
  /^(POST|DELETE) \/api\/security\/totp$/,
  /^POST \/api\/security\/(passkeys\/options|recovery-codes)$/,
];
const CONFIRM_RECENT = [
  /^(GET|POST) \/api\/applications\/[^/]+\/deploy-token$/,
  /^POST \/api\/projects\/[^/]+\/variables\/reveal$/,
  /^PUT \/api\/projects\/[^/]+\/variables$/,
  /^POST \/api\/applications\/[^/]+\/env\/reveal$/,
  /^PUT \/api\/applications\/[^/]+\/env$/,
  /^GET \/api\/databases\/[^/]+\/connection$/,
];

export function needsConfirmation(
  state: DemoState,
  method: string,
  fullPath: string,
  now: number,
): DemoResponse | null {
  if (!state.signedIn) return null;
  const route = `${method} ${fullPath.split("?")[0]}`;
  const fresh = now - state.confirmedAt < 5 * 60_000;
  const once = CONFIRM_ONCE.some((pattern) => pattern.test(route));
  if (!once && !CONFIRM_RECENT.some((pattern) => pattern.test(route))) return null;
  if (fresh && (!once || state.confirmationUnused)) {
    if (once) state.confirmationUnused = false;
    return null;
  }
  return { status: 403, data: { error: "Confirm it is you to continue", confirm: true } };
}

const demoCodes = () =>
  Array.from({ length: 10 }, () => newId().replaceAll("-", "").slice(0, 16).toUpperCase()).map(
    (code) => code.replace(/(.{4})(?=.)/g, "$1-"),
  );

function securityRoutes(
  state: DemoState,
  route: string,
  path: string,
  body: Body,
  now: number,
): DemoResponse | null {
  const { security } = state;
  const confirmed = () => {
    state.confirmedAt = now;
    state.confirmationUnused = true;
    return ok(undefined, 204);
  };
  const id = path.split("/").at(-1);
  switch (route) {
    case "GET /api/auth/confirm":
      return ok({ passkey: security.passkeys.length > 0, code: false });
    case "POST /api/auth/confirm":
      return body?.password
        ? confirmed()
        : fail(400, "Check the highlighted fields", { password: "Enter any password" });
    case "POST /api/auth/confirm/passkey/options":
    case "POST /api/security/passkeys/options":
      return ok({ challengeId: "demo", options: {} });
    case "POST /api/auth/confirm/passkey":
      return confirmed();
    case "GET /api/security": {
      const { totpEnabled, passkeys, recoveryCodesLeft } = security;
      return ok({
        totpEnabled,
        passkeys,
        recoveryCodesLeft,
        sessions: state.sessions,
        passkeysAvailable: true,
      });
    }
    case "POST /api/security/passkeys": {
      const first = security.passkeys.length === 0 && !security.totpEnabled;
      security.passkeys.push({
        id: newId(),
        name: String(body?.name ?? "").trim() || "Passkey",
        rpId: "panel.example.com",
        lastUsedAt: null,
        createdAt: new Date(now).toISOString(),
      });
      if (first) security.recoveryCodesLeft = 10;
      return ok({ recoveryCodes: first ? demoCodes() : null }, 201);
    }
    case "POST /api/security/totp": {
      const secret = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
      return ok({ secret, uri: `otpauth://totp/Nocap%20Cloud:demo?secret=${secret}` });
    }
    case "POST /api/security/totp/enable":
      if (!/^\d{6}$/.test(String(body?.code ?? ""))) {
        return fail(400, "Check the highlighted fields", { code: "Type any 6 digits" });
      }
      security.totpEnabled = true;
      security.recoveryCodesLeft = 10;
      return ok({ recoveryCodes: demoCodes() });
    case "DELETE /api/security/totp":
      security.totpEnabled = false;
      return ok(undefined, 204);
    case "POST /api/security/recovery-codes":
      security.recoveryCodesLeft = 10;
      return ok({ recoveryCodes: demoCodes() });
    case "PUT /api/security/password": {
      const input = parse(passwordChangeSchema, body);
      if (isResponse(input)) return input;
      state.sessions = state.sessions.filter((s) => s.current);
      return ok({ signedOut: 1 });
    }
    case "DELETE /api/security/sessions":
      state.sessions = state.sessions.filter((s) => s.current);
      return ok({ signedOut: 1 });
    case "GET /api/security/access":
      return ok({ access: { allowed: security.allowed, current: "203.0.113.7" } });
    case "PUT /api/security/access": {
      const input = parse(accessSettingsSchema, body);
      if (isResponse(input)) return input;
      security.allowed = input.allowed;
      return ok({ access: { allowed: security.allowed, current: "203.0.113.7" } });
    }
    case "GET /api/activity":
      return ok({ entries: state.activity, next: null });
    case "GET /api/activity/check":
      return ok({ ok: true, checked: state.activity.length, brokenAt: null });
  }
  if (route.startsWith("DELETE /api/security/passkeys/")) {
    security.passkeys = security.passkeys.filter((key) => key.id !== id);
    return ok(undefined, 204);
  }
  if (route.startsWith("DELETE /api/security/sessions/")) {
    state.sessions = state.sessions.filter((session) => session.id !== id);
    return ok(undefined, 204);
  }
  return null;
}

// ---------------------------------------------------------------- router

/** Answers one API call against `state`, changing it in place like the real server would. */
export function handle(
  state: DemoState,
  method: string,
  fullPath: string,
  body: Body,
  now = Date.now(),
): DemoResponse {
  const [path = "", queryString = ""] = fullPath.split("?");
  const query = new URLSearchParams(queryString);
  const route = `${method} ${path}`;
  advance(state, now);

  if (route === "GET /api/health") return ok({ status: "ok", version: "demo" });
  if (route === "GET /api/setup/status") return ok({ needsSetup: false, codeRequired: false });
  if (route === "POST /api/setup") return fail(409, "Setup is already done. Sign in instead.");

  if (route === "POST /api/auth/login") {
    const email = String(body?.email ?? "").trim();
    const password = String(body?.password ?? "");
    const fields: Record<string, string> = {};
    if (!email) fields.email = "Enter any email address";
    if (!password) fields.password = "Enter any password";
    if (Object.keys(fields).length) return fail(400, "Check the highlighted fields", fields);
    state.signedIn = true;
    return ok({ user: DEMO_USER });
  }

  if (route === "POST /api/auth/passkey/options") return ok({ challengeId: "demo", options: {} });
  if (route === "POST /api/auth/passkey/login") {
    state.signedIn = true;
    return ok({ user: DEMO_USER });
  }

  if (!state.signedIn) return fail(401, "Sign in to continue");

  const security = securityRoutes(state, route, path, body, now);
  if (security) return security;

  if (route === "GET /api/auth/me") return ok({ user: DEMO_USER });
  if (route === "POST /api/auth/logout") {
    state.signedIn = false;
    return ok(undefined, 204);
  }

  if (route === "GET /api/overview") return ok(overview(state, now));

  // ---- settings and Git accounts
  if (route === "GET /api/settings" || route === "PATCH /api/settings") {
    if (method === "PATCH") {
      const value = String(body?.panelUrl ?? "")
        .trim()
        .replace(/\/+$/, "");
      if (value && !/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(value)) {
        return fail(400, "Check the highlighted fields", {
          panelUrl: "Use a full address, like https://panel.example.com",
        });
      }
      state.panelUrl = value || null;
    }
    return ok({
      settings: {
        panelUrl: state.panelUrl,
        hooksUrl: state.panelUrl,
        access: "vpn",
        serverIp: "203.0.113.10",
        version: "demo",
        secretConfigured: true,
        dockerNetwork: "nocapcloud",
        update: null,
      },
    });
  }

  // ---- shared variables
  const ofProject = /^\/api\/projects\/([^/]+)\/variables(\/reveal)?$/.exec(path);
  if (ofProject) {
    const id = ofProject[1] ?? "";
    if (!state.projects.some((p) => p.id === id)) return fail(404, "Project not found");
    if (ofProject[2]) return ok({ vars: state.sharedVars[id] ?? [] });
    if (method === "PUT") {
      const input = parse(envVarsSchema, body);
      if (isResponse(input)) return input;
      state.sharedVars[id] = keepValues(input.vars, state.sharedVars[id]);
    }
    const apps = state.apps.filter((a) => a.projectId === id);
    const sets = (app: string, key: string) =>
      (state.env[app] ?? []).some((v) => v.key === key) ||
      linkedVariables(state, app).some((l) => l.variable === key);
    const vars: SharedVar[] = (state.sharedVars[id] ?? []).map(({ key }) => ({
      key,
      value: null,
      usedBy: apps.filter((a) => !sets(a.id, key)).map((a) => a.name),
    }));
    return ok({ vars });
  }

  if (route === "GET /api/git-providers") return ok({ providers: state.providers });
  if (route === "POST /api/git-providers/github/manifest") {
    // The real panel goes to GitHub here. The demo adds a sample account instead.
    if (!state.providers.some((p) => p.id === DEMO_GITHUB.id)) state.providers.unshift(DEMO_GITHUB);
    return ok({ action: "#", manifest: "{}" });
  }
  if (route === "POST /api/git-providers/gitlab") {
    const token = String(body?.token ?? "");
    if (token.length < 10) {
      return fail(400, "Check the highlighted fields", { token: "Paste a personal access token" });
    }
    const provider: GitProvider = {
      id: newId(),
      type: "gitlab",
      name: "GitLab · demo-team",
      url: String(body?.baseUrl ?? "https://gitlab.com"),
      installed: true,
      installUrl: null,
      createdAt: new Date(now).toISOString(),
    };
    state.providers.push(provider);
    return ok({ provider }, 201);
  }
  const m0 = /^\/api\/git-providers\/([^/]+)(?:\/(repos|branches))?$/.exec(path);
  if (m0) {
    const provider = state.providers.find((p) => p.id === m0?.[1]);
    if (!provider) return fail(404, "Git account not found");
    if (method === "DELETE" && !m0[2]) {
      state.providers = state.providers.filter((p) => p.id !== provider.id);
      for (const app of state.apps) {
        if (app.gitProvider?.id === provider.id) app.gitProvider = null;
      }
      return ok(undefined, 204);
    }
    if (m0[2] === "repos") {
      const repos =
        DEMO_REPOS[provider.id] ??
        [
          ["demo-team/api", true],
          ["demo-team/web", true],
        ].map(([fullName, isPrivate]) => ({
          fullName: String(fullName),
          url: `${provider.url}/${fullName}.git`,
          private: Boolean(isPrivate),
          defaultBranch: "main",
          updatedAt: new Date(now - 7200_000).toISOString(),
        }));
      return ok({ repos });
    }
    if (m0[2] === "branches") return ok({ branches: ["main", "staging", "develop"] });
  }

  // ---- projects
  if (route === "GET /api/projects") {
    return ok({ projects: newest(state.projects).map((p) => toProject(state, p)) });
  }
  if (route === "POST /api/projects") {
    const { fields, result } = readProjectInput(body, false);
    if (Object.keys(fields).length) return fail(400, "Check the highlighted fields", fields);
    const stamp = new Date(now).toISOString();
    const project: DemoProject = {
      id: newId(),
      name: result.name ?? "",
      description: result.description ?? null,
      createdAt: stamp,
      updatedAt: stamp,
    };
    state.projects.push(project);
    return ok({ project: toProject(state, project) }, 201);
  }

  // ---- monitoring
  if (route === "GET /api/monitoring/logs") return ok(serviceLogs(state, query, now));
  if (route === "GET /api/monitoring") {
    const range = readRange(query.get("range"));
    return ok({
      range,
      server: {
        cpus: 4,
        memoryTotal: 8 * 1024 ** 3,
        points: slots(range, now).map((t) => serverPoint(t, RANGES[range].ms)),
      },
      services: monitoredServices(state, range, now),
      incidents: [...state.incidents].sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
    });
  }
  const ms = /^\/api\/monitoring\/services\/([^/]+)$/.exec(path);
  if (ms && method === "GET") {
    const range = readRange(query.get("range"));
    const service = monitoredServices(state, range, now).find((x) => x.id === ms[1]);
    if (!service) return fail(404, "Service not found");
    const live = service.status === "running";
    const points = live
      ? servicePoints(service.id, service.kind === "app" ? "app" : "db", range, now)
      : [];
    const outage = now - 5.1 * 3600_000;
    return ok({
      range,
      points,
      checks:
        service.kind === "app" && live
          ? slots(range, now).map((t) => {
              const hit = service.id === INGEST && outage >= t && outage < t + RANGES[range].ms;
              return {
                t,
                up: hit ? (range === "24h" ? 0.73 : 0.97) : 1,
                ms: (service.responseMs ?? 10) + Math.round(Math.abs(Math.sin(t / 700_000)) * 9),
              };
            })
          : [],
      uptime: service.uptime,
      responseMs: service.responseMs,
    });
  }
  const ir = /^\/api\/monitoring\/incidents\/([^/]+)(\/note)?$/.exec(path);
  if (ir) {
    const incident = state.incidents.find((i) => i.id === ir[1]);
    if (!incident) return fail(404, "Incident not found");
    if (ir[2]) {
      const note = String(body?.note ?? "").trim() || null;
      state.watch.notes[incident.id] = note;
      return ok({ note });
    }
    const logs = serviceLogs(state, new URLSearchParams({ range: "24h" }), now).lines;
    return ok(incidentReport(state, incident, logs));
  }
  if (route === "GET /api/monitoring/traffic") return ok(trafficReport(state, query, now));
  const watched = watchRoutes(state, route, query, body, now, newId);
  if (watched) return watched as ReturnType<typeof ok>;

  // ---- databases
  if (route === "GET /api/databases") {
    return ok({ databases: newest(state.databases).map((d) => toDatabase(state, d)) });
  }
  const pd = /^\/api\/projects\/([^/]+)\/(databases|usage)$/.exec(path);
  if (pd) {
    const project = state.projects.find((p) => p.id === pd[1]);
    if (!project) return fail(404, "Project not found");
    if (pd[2] === "usage" && method === "GET") {
      const usage: Record<string, { cpu: number; memory: number }> = {};
      for (const a of state.apps) {
        if (a.projectId === project.id && a.status === "running")
          usage[a.id] = demoUsage(a.id, "app", now);
      }
      for (const d of state.databases) {
        if (d.projectId === project.id && d.status === "running")
          usage[d.id] = demoUsage(d.id, "db", now);
      }
      return ok({ available: true, usage });
    }
    if (pd[2] === "databases" && method === "GET") {
      const list = newest(state.databases.filter((d) => d.projectId === project.id));
      return ok({ databases: list.map((d) => toDatabase(state, d)) });
    }
    if (pd[2] === "databases" && method === "POST") {
      const input = parse(databaseInputSchema, body);
      if (isResponse(input)) return input;
      const stamp = new Date(now).toISOString();
      const id = newId();
      const db: DemoDatabase = {
        id,
        projectId: project.id,
        name: input.name,
        engine: input.engine,
        version: input.version ?? DATABASE_ENGINES[input.engine].versions[0] ?? "latest",
        status: "starting",
        error: null,
        dbName: input.engine === "redis" ? "0" : (input.dbName ?? "app"),
        username: input.engine === "redis" ? "default" : "nocap",
        password: newId().replaceAll("-", "").slice(0, 32),
        createdAt: stamp,
        updatedAt: stamp,
      };
      state.databases.push(db);
      return ok({ database: toDatabase(state, db) }, 201);
    }
  }

  const md = /^\/api\/databases\/([^/]+)(?:\/(.+))?$/.exec(path);
  if (md) {
    const db = state.databases.find((d) => d.id === md[1]);
    if (!db) return fail(404, "Database not found");
    const sub = md[2] ?? "";
    if (sub === "" && method === "GET") return ok({ database: toDatabase(state, db) });
    if (sub === "connection" && method === "GET") {
      return ok({ password: db.password, url: connectionUrl(db) });
    }
    if (sub === "logs" && method === "GET") {
      return ok({
        logs: db.status === "starting" ? "" : databaseLogs(db, now),
        running: db.status === "running",
      });
    }
    const action = /^actions\/(start|stop|restart)$/.exec(sub)?.[1];
    if (action && method === "POST") {
      if (db.status === "starting") return fail(409, "The database is still starting.");
      if (action === "stop" && db.status !== "running")
        return fail(409, "The database is not running.");
      if (db.status === "failed") {
        db.status = "starting";
        db.updatedAt = new Date(now).toISOString();
      } else {
        db.status = action === "stop" ? "stopped" : "running";
      }
      return ok({ database: toDatabase(state, db) });
    }
    if (sub === "links" && method === "POST") {
      const input = parse(databaseLinkSchema, body);
      if (isResponse(input)) return input;
      const target = state.apps.find((a) => a.id === input.applicationId);
      if (!target) return fail(404, "Application not found");
      if (target.projectId !== db.projectId) {
        return fail(400, "Link apps from the same project as the database.");
      }
      const variable = input.variable ?? DATABASE_ENGINES[db.engine].variable;
      if ((state.env[target.id] ?? []).some((v) => v.key === variable)) {
        return fail(400, "Check the highlighted fields", {
          variable: `The app already has ${variable} in Environment. Remove it or pick another name.`,
        });
      }
      if (state.links.some((l) => l.applicationId === target.id && l.variable === variable)) {
        return fail(400, "Check the highlighted fields", {
          variable: `The app already gets ${variable} from a linked database.`,
        });
      }
      state.links.push({ id: newId(), databaseId: db.id, applicationId: target.id, variable });
      return ok({ database: toDatabase(state, db) }, 201);
    }
    if (sub === "" && method === "DELETE") {
      if (db.status === "starting") return fail(409, "Wait for the database to finish starting.");
      const users = state.links
        .filter((l) => l.databaseId === db.id)
        .map((l) => state.apps.find((a) => a.id === l.applicationId)?.name ?? "an app");
      if (users.length) return fail(409, `Unlink it from ${[...new Set(users)].join(", ")} first.`);
      state.databases = state.databases.filter((d) => d.id !== db.id);
      return ok(undefined, 204);
    }
  }

  const ml = /^\/api\/database-links\/([^/]+)$/.exec(path);
  if (ml && method === "DELETE") {
    const before = state.links.length;
    state.links = state.links.filter((l) => l.id !== ml[1]);
    return state.links.length < before ? ok(undefined, 204) : fail(404, "Link not found");
  }

  let m = /^\/api\/projects\/([^/]+)(\/applications)?$/.exec(path);
  if (m) {
    const project = state.projects.find((p) => p.id === m?.[1]);
    if (!project) return fail(404, "Project not found");
    if (m[2]) {
      if (method === "GET") {
        const list = newest(state.apps.filter((a) => a.projectId === project.id));
        return ok({ applications: list.map((a) => toApplication(state, a)) });
      }
      if (method === "POST") {
        const input = parse(applicationInputSchema, body);
        if (isResponse(input)) return input;
        const stamp = new Date(now).toISOString();
        const provider =
          input.source === "git" && input.gitProviderId
            ? state.providers.find((p) => p.id === input.gitProviderId)
            : undefined;
        if (input.source === "git" && input.gitProviderId && !provider) {
          return fail(404, "Git account not found");
        }
        const id = newId();
        const app: DemoApp = {
          id,
          projectId: project.id,
          name: input.name,
          source: input.source,
          repoUrl: input.source === "git" ? input.repoUrl : null,
          gitProvider: provider
            ? { id: provider.id, type: provider.type, name: provider.name }
            : null,
          autoDeploy: input.source === "git" && Boolean(provider) && input.autoDeploy,
          deployToken: id.replaceAll("-", "").repeat(2),
          branch: input.source === "git" ? input.branch : "main",
          dockerfilePath: input.source === "git" ? input.dockerfilePath : "Dockerfile",
          image: input.source === "image" ? input.image : null,
          port: input.port,
          healthPath: "/",
          releaseCommand: null,
          memoryMb: null,
          cpus: null,
          stack: input.source === "image" ? stackFromImage(input.image) : null,
          status: "idle",
          createdAt: stamp,
          updatedAt: stamp,
        };
        state.apps.push(app);
        return ok({ application: toApplication(state, app) }, 201);
      }
    }
    if (method === "GET") return ok({ project: toProject(state, project) });
    if (method === "PATCH") {
      const { fields, result } = readProjectInput(body, true);
      if (Object.keys(fields).length) return fail(400, "Check the highlighted fields", fields);
      Object.assign(project, result, { updatedAt: new Date(now).toISOString() });
      return ok({ project: toProject(state, project) });
    }
    if (method === "DELETE") {
      const ids = new Set(state.apps.filter((a) => a.projectId === project.id).map((a) => a.id));
      state.projects = state.projects.filter((p) => p.id !== project.id);
      state.apps = state.apps.filter((a) => !ids.has(a.id));
      state.deployments = state.deployments.filter((d) => !ids.has(d.applicationId));
      state.domains = state.domains.filter((d) => !ids.has(d.applicationId));
      const dbIds = new Set(
        state.databases.filter((d) => d.projectId === project.id).map((d) => d.id),
      );
      state.databases = state.databases.filter((d) => !dbIds.has(d.id));
      state.links = state.links.filter(
        (l) => !ids.has(l.applicationId) && !dbIds.has(l.databaseId),
      );
      return ok(undefined, 204);
    }
  }

  // ---- applications
  if (route === "GET /api/applications") {
    return ok({ applications: newest(state.apps).map((a) => toApplication(state, a)) });
  }

  m = /^\/api\/applications\/([^/]+)(?:\/(.+))?$/.exec(path);
  if (m) {
    const app = state.apps.find((a) => a.id === m?.[1]);
    if (!app) return fail(404, "Application not found");
    const sub = m[2] ?? "";

    if (sub === "" && method === "GET") return ok({ application: toApplication(state, app) });
    if (sub === "" && method === "PATCH") {
      const input = parse(applicationUpdateSchema, body);
      if (isResponse(input)) return input;
      for (const [key, value] of Object.entries(input)) {
        if (value !== undefined) Object.assign(app, { [key]: value });
      }
      app.updatedAt = new Date(now).toISOString();
      return ok({ application: toApplication(state, app) });
    }
    if (sub === "" && method === "DELETE") {
      if (app.status === "building") {
        return fail(409, "Wait for the deployment to finish before deleting the app.");
      }
      state.apps = state.apps.filter((a) => a.id !== app.id);
      state.deployments = state.deployments.filter((d) => d.applicationId !== app.id);
      state.domains = state.domains.filter((d) => d.applicationId !== app.id);
      state.links = state.links.filter((l) => l.applicationId !== app.id);
      return ok(undefined, 204);
    }

    if (sub === "deploy" && method === "POST") {
      if (app.status === "building") {
        return fail(409, "A deployment of this app is already in progress.");
      }
      const previous = state.deployments.some((d) => d.applicationId === app.id);
      const count = state.deployments.length + 1;
      const deployment: DemoDeployment = {
        id: newId(),
        applicationId: app.id,
        status: "queued",
        // The sample admin console keeps failing until its settings change, to show a failed build.
        outcome:
          app.id.endsWith("000000000003") && app.updatedAt === app.createdAt ? "failed" : "running",
        trigger: previous ? "redeploy" : "manual",
        commitSha: app.source === "git" ? sha(count + 11) : null,
        commitMessage: app.source === "git" ? (COMMITS[count % COMMITS.length] ?? null) : null,
        imageTag:
          app.source === "image"
            ? app.image
            : `nocap/${app.id.slice(0, 8)}:${String(count).padStart(8, "0")}`,
        error: null,
        startedAt: new Date(now + 800).toISOString(),
        finishedAt: null,
        createdAt: new Date(now).toISOString(),
      };
      state.deployments.push(deployment);
      app.status = "building";
      return ok({ deployment: toDeployment(state, deployment) }, 202);
    }

    if (sub === "deploy-token") {
      if (method === "POST") app.deployToken = newId().replaceAll("-", "").repeat(2);
      return ok({ deployToken: app.deployToken });
    }

    if (sub === "deployments" && method === "GET") {
      const list = newest(state.deployments.filter((d) => d.applicationId === app.id));
      return ok({ deployments: list.map((d) => toDeployment(state, d)) });
    }

    const action = /^actions\/(start|stop|restart)$/.exec(sub)?.[1];
    if (action && method === "POST") {
      if (!state.deployments.some((d) => d.applicationId === app.id && d.status === "running")) {
        return fail(409, "Deploy the app first.");
      }
      app.status = action === "stop" ? "stopped" : "running";
      return ok({ application: toApplication(state, app) });
    }
    if (sub.startsWith("actions/")) return fail(404, "Unknown action");

    if (sub === "logs" && method === "GET") {
      const live = app.status === "running";
      const deployed = state.deployments.some(
        (d) => d.applicationId === app.id && d.status === "running",
      );
      return ok({ logs: deployed ? containerLogs(app, now) : "", running: live });
    }

    if (sub === "domains" && method === "GET") {
      return ok({ domains: state.domains.filter((d) => d.applicationId === app.id) });
    }
    if (sub === "domains" && method === "POST") {
      const input = parse(domainInputSchema, body);
      if (isResponse(input)) return input;
      const names = [input.hostname];
      if (input.www && !input.hostname.startsWith("www.")) names.push(`www.${input.hostname}`);
      if (state.domains.some((d) => names.includes(d.hostname))) {
        return fail(400, "Check the highlighted fields", {
          hostname: "This domain is already used by an app",
        });
      }
      const at = new Date(now).toISOString();
      const added = names.map((hostname, i): Domain => ({
        ...{ id: newId(), applicationId: app.id, hostname, https: true },
        redirectTo: i > 0 ? input.hostname : null,
        ...{ checkedAt: at, pointsHere: false, pointsTo: null, ipv6: null, hasCertificate: false },
        createdAt: at,
      }));
      state.domains.push(...added);
      return ok({ domain: added[0] }, 201);
    }

    if (sub === "env" && method === "GET") {
      const vars = namesOf(state.env[app.id]);
      const shared = (state.sharedVars[app.projectId] ?? []).map((v) => v.key);
      return ok({ vars, linked: linkedVariables(state, app.id), shared });
    }
    if (sub === "env/reveal" && method === "POST") return ok({ vars: state.env[app.id] ?? [] });
    if (sub === "env" && method === "PUT") {
      const input = parse(envVarsSchema, body);
      if (isResponse(input)) return input;
      const taken = new Set(linkedVariables(state, app.id).map((l) => l.variable));
      const clash = input.vars.find((v) => taken.has(v.key));
      if (clash) {
        return fail(
          400,
          `${clash.key} comes from a linked database. Unlink it first or use another name.`,
        );
      }
      const vars = keepValues(input.vars, state.env[app.id]);
      const nowhere = namesOf(vars).find((v) => !v.build && !v.run);
      if (nowhere) return fail(400, `Choose Build, Running app or both for ${nowhere.key}.`);
      state.env[app.id] = vars;
      return ok({ vars: namesOf(vars) });
    }
  }

  m = /^\/api\/domains\/([^/]+)(\/check)?$/.exec(path);
  if (m) {
    const domain = state.domains.find((d) => d.id === m?.[1]);
    if (!domain) return fail(404, "Domain not found");
    if (m[2]) {
      // In the demo the record is always right by the time someone checks.
      Object.assign(domain, {
        ...{ pointsHere: true, pointsTo: null, hasCertificate: true },
        checkedAt: new Date(now).toISOString(),
      });
      return ok({ domain });
    }
    if (method === "PATCH") {
      const input = parse(domainUpdateSchema, body);
      if (isResponse(input)) return input;
      domain.redirectTo = input.redirectTo;
      return ok({ domain });
    }
    if (method === "DELETE") {
      state.domains = state.domains.filter((d) => d !== domain);
      for (const other of state.domains) {
        if (other.redirectTo === domain.hostname) other.redirectTo = null;
      }
      return ok(undefined, 204);
    }
  }

  // ---- deployments
  if (route === "GET /api/deployments") {
    const limit = Math.min(Number(query.get("limit")) || 30, 100);
    return ok({
      deployments: newest(state.deployments)
        .slice(0, limit)
        .map((d) => toDeployment(state, d)),
    });
  }
  m = /^\/api\/deployments\/([^/]+)\/go-back$/.exec(path);
  if (m && method === "POST") {
    const version = state.deployments.find((d) => d.id === m?.[1]);
    if (!version) return fail(404, "Deployment not found");
    const own = state.deployments.filter((d) => d.applicationId === version.applicationId);
    if (own.some((d) => d.status === "queued" || d.status === "building")) {
      return fail(409, "A deployment of this app is already in progress.");
    }
    if (
      !canGoBack(
        version,
        own.find((d) => d.status === "running"),
      )
    ) {
      return fail(409, "Only a version that was live before can be used again.");
    }
    const deployment: DemoDeployment = {
      ...version,
      id: newId(),
      status: "queued",
      outcome: "running",
      trigger: "go_back",
      error: null,
      startedAt: new Date(now + 800).toISOString(),
      finishedAt: null,
      createdAt: new Date(now).toISOString(),
    };
    state.deployments.push(deployment);
    const target = state.apps.find((a) => a.id === version.applicationId);
    if (target) target.status = "building";
    return ok({ deployment: toDeployment(state, deployment) }, 202);
  }
  m = /^\/api\/deployments\/([^/]+)(\/logs)?$/.exec(path);
  if (m && method === "GET") {
    const d = state.deployments.find((x) => x.id === m?.[1]);
    if (!d) return fail(404, "Deployment not found");
    if (!m[2]) return ok({ deployment: toDeployment(state, d) });
    const offset = Number(query.get("offset")) || 0;
    const { text, done } = logText(state, d, now);
    return ok({ text: text.slice(offset), next: Math.max(offset, text.length), done });
  }

  return fail(404, "Not found");
}

let state: DemoState | undefined;

/** The demo version of one API call: loads the saved state, answers, saves. */
export async function demoRequest(
  method: string,
  path: string,
  body: unknown,
): Promise<DemoResponse> {
  state ??= loadState();
  // A short pause, so loading states show like they do against a real server.
  await new Promise((resolve) => setTimeout(resolve, 120));
  const asked = needsConfirmation(state, method, path, Date.now());
  const response = asked ?? handle(state, method, path, body as Body);
  saveState(state);
  return response;
}
