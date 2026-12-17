import { existsSync } from "node:fs";
import { join } from "node:path";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { sql } from "drizzle-orm";
import Fastify, {
  type FastifyInstance,
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";
import type { Database } from "@nocap/db";
import type { ApiError, HealthResponse, PublicUser } from "@nocap/shared";
import { setUpAudit } from "./audit";
import { AccessList } from "./auth/access";
import { PasskeyService } from "./auth/passkeys";
import { findSession, readSessionToken, type SessionState } from "./auth/sessions";
import { Certificates } from "./certificates";
import type { Config } from "./config";
import { DatabaseService } from "./databases";
import { Deployer } from "./deployer";
import { DomainService } from "./domains";
import { GitService } from "./git";
import { ConfirmError } from "./http";
import { LogStore } from "./log-store";
import { Monitor } from "./monitor";
import { alertRoutes } from "./routes/alerts";
import { applicationRoutes } from "./routes/applications";
import { authRoutes } from "./routes/auth";
import { databaseRoutes } from "./routes/databases";
import { gitRoutes } from "./routes/git";
import { incidentRoutes } from "./routes/incidents";
import { monitoringRoutes } from "./routes/monitoring";
import { overviewRoutes } from "./routes/overview";
import { projectRoutes } from "./routes/projects";
import { securityRoutes } from "./routes/security";
import { trafficRoutes } from "./routes/traffic";
import { uptimeRoutes } from "./routes/uptime";
import { DockerCliRuntime, type Runtime } from "./runtime";

declare module "fastify" {
  interface FastifyRequest {
    user: PublicUser | null;
    session: SessionState | null;
  }
  interface FastifyInstance {
    deployer: Deployer;
    databases: DatabaseService;
    monitor: Monitor;
    domains: DomainService;
  }
}

export interface AppContext {
  db: Database;
  config: Config;
  runtime: Runtime;
  deployer: Deployer;
  git: GitService;
  databases: DatabaseService;
  monitor: Monitor;
  logs: LogStore;
  certificates: Certificates;
  domains: DomainService;
  passkeys: PasskeyService;
  access: AccessList;
}

/** What buildApp needs; the runtime and deployer are created when not given (tests pass fakes). */
export interface AppOptions {
  db: Database;
  config: Config;
  runtime?: Runtime;
  deployer?: Deployer;
  git?: GitService;
  databases?: DatabaseService;
  monitor?: Monitor;
  logs?: LogStore;
  certificates?: Certificates;
  domains?: DomainService;
}

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "same-origin",
  "content-security-policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
    "font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; " +
    // GitHub: the panel posts the app manifest to github.com to create the GitHub App.
    "form-action 'self' https://github.com",
};

/** Calls that do not come from the panel. Each is checked against its own secret. */
const isWebhook = (path: string) =>
  path.startsWith("/api/webhooks/") || path.startsWith("/api/hooks/");

/**
 * Refuses changes sent by another site. The session cookie is SameSite=Lax, but browsers count
 * every subdomain as the same site, and apps deployed here often live next to the panel's domain.
 */
export function isCrossOrigin(request: FastifyRequest): boolean {
  if (request.method === "GET" || request.method === "HEAD") return false;
  const site = request.headers["sec-fetch-site"];
  if (site !== undefined) return site !== "same-origin";
  // Browsers leave Sec-Fetch-Site out on plain HTTP, but send Origin with every change.
  const origin = request.headers.origin;
  if (origin === undefined) return false;
  return !URL.canParse(origin) || new URL(origin).host !== request.host;
}

export async function buildApp(
  options: AppOptions,
  logger: FastifyServerOptions["logger"] = false,
): Promise<FastifyInstance> {
  const { db, config } = options;

  const app = Fastify({
    logger,
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 1024 * 1024,
  });

  const runtime = options.runtime ?? new DockerCliRuntime();
  const git = options.git ?? new GitService(db, config);
  const logs = options.logs ?? new LogStore(runtime, config);
  const databases =
    options.databases ?? new DatabaseService({ db, config, runtime, logs, log: app.log });
  const certificates = options.certificates ?? new Certificates();
  const domains = options.domains ?? new DomainService({ db, config, certificates, log: app.log });
  const deployer =
    options.deployer ??
    new Deployer({ db, config, runtime, git, databases, logs, domains, log: app.log });
  // Created here, started in index.ts: tests run its rounds by hand.
  const monitor = options.monitor ?? new Monitor({ db, config, runtime, logs, log: app.log });
  setUpAudit(db, config.NOCAP_SECRET);
  const passkeys = new PasskeyService(db);
  const access = new AccessList(db);
  const ctx: AppContext = {
    db,
    config,
    runtime,
    deployer,
    git,
    databases,
    monitor,
    logs,
    certificates,
    domains,
    passkeys,
    access,
  };
  app.decorate("deployer", deployer);
  app.decorate("databases", databases);
  app.decorate("monitor", monitor);
  app.decorate("domains", domains);
  app.addHook("onClose", async () => {
    monitor.stop();
    domains.stop();
  });

  app.decorateRequest("user", null);
  app.decorateRequest("session", null);

  await app.register(cookie);
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: () => ({
      statusCode: 429,
      error: "Too many attempts. Wait a minute and try again.",
    }),
  });

  app.addHook("onSend", async (request, reply) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) reply.header(name, value);
    if (request.protocol === "https") {
      reply.header("strict-transport-security", "max-age=31536000");
    }
    // Answers can hold secrets and private data, so no browser or proxy keeps a copy.
    if (request.url.startsWith("/api/")) reply.header("cache-control", "no-store");
  });

  // Load the signed-in user for API calls only; static files do not need the database.
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    if (!path.startsWith("/api/") || path === "/api/health" || isWebhook(path)) return;
    if (isCrossOrigin(request)) {
      return reply
        .code(403)
        .send({ error: "This request came from another site" } satisfies ApiError);
    }
    if (!(await access.permits(request.ip))) {
      return reply
        .code(403)
        .send({ error: "This panel does not allow your address" } satisfies ApiError);
    }
    const token = readSessionToken(request);
    const found = token ? await findSession(db, token, config.SESSION_IDLE_DAYS) : null;
    if (found) {
      request.user = found.user;
      request.session = found.session;
    }
  });

  app.setErrorHandler((error: Error & { statusCode?: number; error?: string }, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status >= 500) {
      request.log.error({ err: error }, "request failed");
      const body: ApiError = { error: "Something went wrong. Check the server logs." };
      return reply.code(500).send(body);
    }
    const body: ApiError = { error: error.error ?? error.message };
    if (error instanceof ConfirmError) body.confirm = true;
    return reply.code(status).send(body);
  });

  app.get("/api/health", async (_request, reply) => {
    try {
      await db.execute(sql`select 1`);
    } catch {
      return reply.code(503).send({ error: "Database is not reachable" } satisfies ApiError);
    }
    return { status: "ok", version: config.NOCAP_VERSION } satisfies HealthResponse;
  });

  await authRoutes(app, ctx);
  await projectRoutes(app, ctx);
  await applicationRoutes(app, ctx);
  await overviewRoutes(app, ctx);
  await gitRoutes(app, ctx);
  await databaseRoutes(app, ctx);
  await monitoringRoutes(app, ctx);
  await incidentRoutes(app, ctx);
  await uptimeRoutes(app, ctx);
  await trafficRoutes(app, ctx);
  await alertRoutes(app, ctx);
  await securityRoutes(app, ctx);

  const publicDir = config.PUBLIC_DIR;
  const servePanel = publicDir !== undefined && existsSync(join(publicDir, "index.html"));
  if (servePanel) {
    await app.register(fastifyStatic, {
      root: publicDir,
      wildcard: false,
      // We set cache-control ourselves below; the plugin default would overwrite it.
      cacheControl: false,
      setHeaders: (reply, path) => {
        // Vite puts hashed files in /assets, so they can be cached forever.
        // Normalise separators so this also works on Windows during development.
        const immutable = path.replaceAll("\\", "/").includes("/assets/");
        reply.header(
          "cache-control",
          immutable ? "public, max-age=31536000, immutable" : "no-cache",
        );
      },
    });
  }

  app.setNotFoundHandler(async (request, reply) => {
    // Unknown API routes and missing build files are 404s; every other GET is a panel page
    // handled by client-side routing.
    const isFile = request.url.startsWith("/assets/") || /\.[a-z0-9]+(\?.*)?$/i.test(request.url);
    if (request.url.startsWith("/api/") || isFile || !servePanel || request.method !== "GET") {
      return reply.code(404).send({ error: "Not found" } satisfies ApiError);
    }
    // cacheControl: false stops @fastify/static from replacing our header with max-age=0,
    // so browsers always check for a new panel after an update.
    return reply
      .header("cache-control", "no-cache")
      .sendFile("index.html", { cacheControl: false });
  });

  return app;
}
