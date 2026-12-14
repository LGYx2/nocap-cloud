import { z } from "zod";
import type { StackId } from "./catalog";
import { APP_NAME_MAX, ENV_KEY_MAX, ENV_VALUE_MAX, ENV_VARS_MAX } from "./constants";

// ---------------------------------------------------------------- applications

export type AppSource = "git" | "image";
export type AppStatus = "idle" | "building" | "running" | "stopped" | "failed";
export type DeploymentStatus =
  "queued" | "building" | "running" | "failed" | "rolled_back" | "superseded";

/** https:// Git URLs only, so nothing can be passed to git as an option or a local path. */
const repoUrl = z
  .string()
  .trim()
  .max(300)
  .regex(/^https:\/\/[a-z0-9.-]+(:\d+)?\/[\w.~/-]+$/i, {
    error: "Use an https:// address, like https://github.com/you/app.git",
  });

const branch = z
  .string()
  .trim()
  .min(1, { error: "Enter a branch" })
  .max(100)
  .regex(/^(?!-)(?!.*\.\.)[\w./-]+$/, { error: "Letters, numbers, / . _ and - only" });

const dockerfilePath = z
  .string()
  .trim()
  .min(1, { error: "Enter the Dockerfile path" })
  .max(200)
  .regex(/^(?!\/)(?!.*\.\.)[\w./-]+$/, { error: "A path inside the repository, like Dockerfile" });

/** Docker image reference: registry/name:tag or @sha256 digest. */
const image = z
  .string()
  .trim()
  .min(1, { error: "Enter an image, like nginx:alpine" })
  .max(255)
  .regex(/^[a-z0-9][a-z0-9._/:@-]*$/, { error: "Lowercase image name, like nginx:alpine" });

const port = z.coerce
  .number({ error: "Enter a port" })
  .int({ error: "Enter a whole number" })
  .min(1, { error: "Between 1 and 65535" })
  .max(65535, { error: "Between 1 and 65535" });

const appName = z
  .string()
  .trim()
  .min(1, { error: "Give the app a name" })
  .max(APP_NAME_MAX, { error: `Keep it under ${APP_NAME_MAX} characters` });

export const applicationInputSchema = z.discriminatedUnion("source", [
  z.object({
    source: z.literal("git"),
    name: appName,
    repoUrl,
    /** A connected account that can read the repository (needed for private repos). */
    gitProviderId: z.uuid({ error: "Pick a connected account" }).nullish(),
    branch: branch.default("main"),
    dockerfilePath: dockerfilePath.default("Dockerfile"),
    port: port.default(3000),
    autoDeploy: z.boolean().default(true),
  }),
  z.object({
    source: z.literal("image"),
    name: appName,
    image,
    port: port.default(80),
  }),
]);
export type ApplicationInput = z.input<typeof applicationInputSchema>;

export const applicationUpdateSchema = z.object({
  name: appName.optional(),
  repoUrl: repoUrl.optional(),
  branch: branch.optional(),
  dockerfilePath: dockerfilePath.optional(),
  image: image.optional(),
  port: port.optional(),
  healthPath: z
    .string()
    .trim()
    .max(200)
    .regex(/^\/(?!\/)[^\s#]*$/, { error: "A path in the app, like /health" })
    .optional(),
  autoDeploy: z.boolean().optional(),
  /** Empty clears it. */
  releaseCommand: z
    .string()
    .trim()
    .max(1000, { error: "Keep it under 1000 characters" })
    .regex(/^[^\n\r\0]*$/, { error: "Use one line. Join commands with &&" })
    .transform((value) => (value === "" ? null : value))
    .nullish(),
  /** Null removes the limit. */
  memoryMb: z
    .number({ error: "Enter a number of MB" })
    .int({ error: "Use a whole number" })
    .min(16, { error: "At least 16 MB" })
    .max(4_000_000)
    .nullish(),
  cpus: z
    .number({ error: "Enter a number of cores, like 0.5" })
    .min(0.05, { error: "At least 0.05" })
    .max(1024)
    .nullish(),
});
export type ApplicationUpdate = z.input<typeof applicationUpdateSchema>;

export interface Application {
  id: string;
  projectId: string;
  projectName: string;
  name: string;
  source: AppSource;
  repoUrl: string | null;
  /** Connected account used to clone, or null for a public repository. */
  gitProvider: { id: string; type: "github" | "gitlab"; name: string } | null;
  /** Deploy on every push to the branch (connected accounts) or deploy hook call. */
  autoDeploy: boolean;
  branch: string;
  dockerfilePath: string;
  image: string | null;
  port: number;
  /** The page asked for once a minute to see if the app answers. */
  healthPath: string;
  /** Runs in the new version before traffic moves to it, for migrations. */
  releaseCommand: string | null;
  /** Limits for its container, or null for none. */
  memoryMb: number | null;
  cpus: number | null;
  /** Language or framework, found in the repository or read from the image name. */
  stack: StackId | null;
  status: AppStatus;
  domains: string[];
  lastDeployment: Deployment | null;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------- deployments

export interface Deployment {
  id: string;
  applicationId: string;
  applicationName: string;
  projectId: string;
  status: DeploymentStatus;
  trigger: string;
  commitSha: string | null;
  commitMessage: string | null;
  imageTag: string | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface DeploymentLog {
  /** Log text from `offset` on. Ask again with `next` to get only what is new. */
  text: string;
  next: number;
  done: boolean;
}

// ---------------------------------------------------------------- domains

export const domainInputSchema = z.object({
  hostname: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    // Labels of letters, digits and inner hyphens. No lookbehind, so older iPhones can parse it.
    .regex(/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, {
      error: "Enter a domain, like app.example.com",
    }),
  /** Also add the same name with www., which sends visitors on to this one. */
  www: z.boolean().default(false),
});
export type DomainInput = z.input<typeof domainInputSchema>;

export const domainUpdateSchema = z.object({
  /** Another domain of the same app, or null to open the app. */
  redirectTo: z.string().trim().toLowerCase().max(253).nullable(),
});
export type DomainUpdate = z.input<typeof domainUpdateSchema>;

export interface Domain {
  id: string;
  applicationId: string;
  hostname: string;
  https: boolean;
  /** The domain it sends visitors on to, or null when it opens the app. */
  redirectTo: string | null;
  /** When its DNS was last looked up, or null before the first time. */
  checkedAt: string | null;
  pointsHere: boolean;
  /** The other address it points to. Null when it has no record yet. */
  pointsTo: string | null;
  /** An IPv6 record next to the right one, which may lead visitors somewhere else. */
  ipv6: string | null;
  /** It answers with a valid certificate. */
  hasCertificate: boolean;
  createdAt: string;
}

// ---------------------------------------------------------------- environment

export const envVarsSchema = z.object({
  vars: z
    .array(
      z.object({
        key: z
          .string()
          .trim()
          .min(1, { error: "Enter a name" })
          .max(ENV_KEY_MAX)
          .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, { error: "Letters, numbers and _ only" }),
        /** Left out, or null, keeps the value that is already saved. */
        value: z.string().max(ENV_VALUE_MAX, { error: "Value is too long" }).nullish(),
        /** Where an app gets it. Left out: the running app, and the build for public names. */
        build: z.boolean().optional(),
        run: z.boolean().optional(),
      }),
    )
    .max(ENV_VARS_MAX, { error: `Up to ${ENV_VARS_MAX} variables` })
    .refine((vars) => new Set(vars.map((v) => v.key)).size === vars.length, {
      error: "Each name can appear only once",
    }),
});
export type EnvVarsInput = z.input<typeof envVarsSchema>;

export interface EnvVar {
  key: string;
  /** Null until someone confirms it is them and asks to see the values. */
  value: string | null;
}

/** A variable of an app, and where it is available. */
export interface AppVar extends EnvVar {
  /** A build argument, while the image is built. */
  build: boolean;
  /** In the environment of the container. */
  run: boolean;
}

/** A variable of a project, and the apps that get it: those without their own value for it. */
export interface SharedVar extends EnvVar {
  usedBy: string[];
}

/** A variable the app gets from a linked database on every deploy. */
export interface LinkedVariable {
  linkId: string;
  variable: string;
  databaseId: string;
  databaseName: string;
  engine: "postgres" | "mysql" | "mariadb" | "mongodb" | "redis";
}

// ---------------------------------------------------------------- overview

export interface ServerStats {
  hostname: string;
  platform: string;
  cpus: number;
  /** 1-minute load average divided by the number of CPUs, 0 to 1 and above. */
  load: number;
  memory: { total: number; used: number };
  disk: { total: number; used: number } | null;
  uptime: number;
}

export interface DockerInfo {
  available: boolean;
  version: string | null;
  containersRunning: number;
}

export interface Overview {
  counts: {
    projects: number;
    applications: number;
    running: number;
    failed: number;
    databases: number;
    /** Incidents that are still going on. */
    incidents: number;
  };
  deploymentsToday: number;
  /** Deployments per day for the last 14 days, oldest first (UTC dates). */
  activity: Array<{ date: string; total: number; failed: number }>;
  recentDeployments: Deployment[];
  server: ServerStats;
  docker: DockerInfo;
}

export type AppAction = "start" | "stop" | "restart";
