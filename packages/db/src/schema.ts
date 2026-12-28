import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Panel users. Phase 0 has one admin; teams arrive in v0.4. */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    /** Two-factor secret, encrypted. Set while enrolling; it counts once `totpEnabledAt` is set. */
    totpSecretEnc: text("totp_secret_enc"),
    totpEnabledAt: timestamp("totp_enabled_at", { withTimezone: true }),
    /** The last 30-second step a code was accepted for, so a code works only once. */
    totpLastStep: bigint("totp_last_step", { mode: "number" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("users_email_unique").on(sql`lower(${t.email})`)],
);

/** Login sessions. `id` is the SHA-256 hash of the cookie token, never the token itself. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    /** Names the session in the panel, so the token's hash never leaves the server. */
    publicId: uuid("public_id").notNull().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    /** When the person last proved who they are. Opens secrets for a few minutes. */
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    /** A confirmation that has not been spent yet. A dangerous action uses it up. */
    confirmationUnusedAt: timestamp("confirmation_unused_at", { withTimezone: true }),
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
  },
  (t) => [
    index("sessions_user_id_idx").on(t.userId),
    uniqueIndex("sessions_public_id_unique").on(t.publicId),
  ],
);

/** Passkeys. Only the public half is here; the private key never leaves the person's device. */
export const passkeys = pgTable(
  "passkeys",
  {
    /** Credential id from the device, base64url. */
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** COSE public key, base64url. */
    publicKey: text("public_key").notNull(),
    counter: bigint("counter", { mode: "number" }).notNull(),
    transports: jsonb("transports").$type<string[]>(),
    /** The panel's hostname when it was created. A passkey only works there. */
    rpId: text("rp_id").notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("passkeys_user_id_idx").on(t.userId)],
);

/** One-time codes for when the phone or passkey is lost. Stored as hashes. */
export const recoveryCodes = pgTable(
  "recovery_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (t) => [index("recovery_codes_user_id_idx").on(t.userId)],
);

/** Browsers that have signed in before. A sign-in from any other one sends an alert. */
export const knownDevices = pgTable("known_devices", {
  /** SHA-256 hash of the device cookie. */
  id: text("id").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAt(),
});

/** Key-value settings for the install, such as `setup_completed`. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: updatedAt(),
});

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Order of writing. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    metadata: jsonb("metadata"),
    ip: text("ip"),
    /** Keyed hash over this entry and the one before it, so edits and gaps can be found. */
    hash: text("hash"),
    createdAt: createdAt(),
  },
  (t) => [
    index("audit_logs_created_at_idx").on(t.createdAt),
    uniqueIndex("audit_logs_seq_unique").on(t.seq),
  ],
);

export const projects = pgTable("projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  description: text("description"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const gitProviderTypeEnum = pgEnum("git_provider_type", ["github", "gitlab"]);

/**
 * Connected Git accounts. `configEnc` is encrypted JSON: for GitHub, the GitHub App this install
 * created (id, private key, webhook secret, installations); for GitLab, the URL and an access token.
 */
export const gitProviders = pgTable("git_providers", {
  id: uuid("id").primaryKey().defaultRandom(),
  type: gitProviderTypeEnum("type").notNull(),
  name: text("name").notNull(),
  configEnc: text("config_enc").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** "dockerfile" builds a Git repository; "image" runs a ready-made image from a registry. */
export const buildTypeEnum = pgEnum("build_type", ["dockerfile", "compose", "image"]);
export const appStatusEnum = pgEnum("app_status", [
  "idle",
  "building",
  "running",
  "stopped",
  "failed",
]);

export const applications = pgTable(
  "applications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    repoUrl: text("repo_url"),
    /** Set when the repository comes from a connected account (private repos, deploy on push). */
    gitProviderId: uuid("git_provider_id").references(() => gitProviders.id, {
      onDelete: "set null",
    }),
    /** owner/name, used to match push webhooks to apps. */
    repoFullName: text("repo_full_name"),
    autoDeploy: boolean("auto_deploy").notNull().default(true),
    /** Secret part of the deploy hook URL, so any CI can trigger a deploy. */
    deployToken: text("deploy_token")
      .notNull()
      .default(sql`replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')`),
    branch: text("branch").notNull().default("main"),
    buildType: buildTypeEnum("build_type").notNull().default("dockerfile"),
    dockerfilePath: text("dockerfile_path").notNull().default("Dockerfile"),
    image: text("image"),
    port: integer("port"),
    /** The page Nocap asks for once a minute to see if the app answers. */
    healthPath: text("health_path").notNull().default("/"),
    /** Runs in the new image before traffic moves to it, for database migrations. */
    releaseCommand: text("release_command"),
    /** Most memory the app may use, in MB. Null: no limit. */
    memoryMb: integer("memory_mb"),
    /** Most CPU cores the app may use, like 0.5. Null: no limit. */
    cpus: real("cpus"),
    /** Language or framework found in the repository on the last deploy, like "nextjs". */
    stack: text("stack"),
    status: appStatusEnum("status").notNull().default("idle"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("applications_project_id_idx").on(t.projectId),
    index("applications_repo_idx").on(t.repoFullName),
    uniqueIndex("applications_deploy_token_unique").on(t.deployToken),
  ],
);

export const deploymentStatusEnum = pgEnum("deployment_status", [
  "queued",
  "building",
  "running",
  "failed",
  "rolled_back",
  "superseded",
]);

export const deployments = pgTable(
  "deployments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    commitSha: text("commit_sha"),
    commitMessage: text("commit_message"),
    imageTag: text("image_tag"),
    /** The port its container listens on. The app's own port may change before the next one. */
    port: integer("port"),
    status: deploymentStatusEnum("status").notNull().default("queued"),
    /** What started it: "manual", "redeploy" or, later, "push". */
    trigger: text("trigger").notNull().default("manual"),
    /** Short reason shown in the panel when the deployment failed. */
    error: text("error"),
    logPath: text("log_path"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("deployments_application_id_idx").on(t.applicationId, t.createdAt)],
);

export const domains = pgTable(
  "domains",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    hostname: text("hostname").notNull(),
    https: boolean("https").notNull().default(true),
    /** Sends visitors on to this other domain of the app instead of opening it. */
    redirectTo: text("redirect_to"),
    /** What the last look at its DNS and certificate found. */
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    pointsHere: boolean("points_here").notNull().default(false),
    pointsTo: text("points_to"),
    ipv6: text("ipv6"),
    hasCertificate: boolean("has_certificate").notNull().default(false),
    /** When it first pointed here. Before that, asking for a certificate would only fail. */
    pointedAt: timestamp("pointed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("domains_hostname_unique").on(sql`lower(${t.hostname})`)],
);

/** Environment variables. Values are encrypted with AES-256-GCM before they are stored (phase 3). */
export const envVars = pgTable(
  "env_vars",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    valueEnc: text("value_enc").notNull(),
    /** Available while the image is built, and in the running container. */
    build: boolean("build").notNull().default(false),
    run: boolean("run").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("env_vars_app_key_unique").on(t.applicationId, t.key)],
);

/** Variables every app of a project gets, unless the app sets the same name itself. */
export const sharedVars = pgTable(
  "shared_vars",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    valueEnc: text("value_enc").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("shared_vars_project_key_unique").on(t.projectId, t.key)],
);

export const databaseEngineEnum = pgEnum("database_engine", [
  "postgres",
  "mysql",
  "mariadb",
  "mongodb",
  "redis",
]);
export const databaseStatusEnum = pgEnum("database_status", [
  "starting",
  "running",
  "stopped",
  "failed",
]);

/** One-click databases. Each runs in its own container with a named volume for its data. */
export const databases = pgTable(
  "databases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    engine: databaseEngineEnum("engine").notNull(),
    /** Image tag, like 17-alpine. */
    version: text("version").notNull(),
    dbName: text("db_name").notNull(),
    username: text("username").notNull(),
    /** Generated password, encrypted with AES-256-GCM. */
    passwordEnc: text("password_enc").notNull(),
    status: databaseStatusEnum("status").notNull().default("starting"),
    /** Short reason shown in the panel when the database could not start. */
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("databases_project_id_idx").on(t.projectId)],
);

/** A database linked to an app: the app gets the connection URL in `variable` on deploy. */
export const databaseLinks = pgTable(
  "database_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    databaseId: uuid("database_id")
      .notNull()
      .references(() => databases.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    variable: text("variable").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("database_links_app_variable_unique").on(t.applicationId, t.variable),
    index("database_links_database_id_idx").on(t.databaseId),
  ],
);

/**
 * CPU and memory, one row per service per minute, kept for 7 days. `target` is an application
 * or database id, or "server" for the machine itself.
 */
export const metrics = pgTable(
  "metrics",
  {
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    target: text("target").notNull(),
    /** Services: percent of one core. Server: load as a percent of all cores. */
    cpu: real("cpu").notNull(),
    /** Bytes in use. */
    memory: bigint("memory", { mode: "number" }).notNull(),
  },
  (t) => [index("metrics_target_at_idx").on(t.target, t.at)],
);

/** One row per app per minute: did the app answer on its port, and how fast. */
export const uptimeChecks = pgTable(
  "uptime_checks",
  {
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    ok: boolean("ok").notNull(),
    /** HTTP status, or null when nothing answered. */
    status: integer("status"),
    ms: integer("ms"),
  },
  (t) => [index("uptime_checks_app_at_idx").on(t.applicationId, t.at)],
);

/** Addresses outside this server that Nocap also checks. */
export const addressChecks = pgTable("address_checks", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  everyMinutes: integer("every_minutes").notNull().default(1),
  createdAt: createdAt(),
});

/**
 * Checks counted per day, kept for 30 days. Reading a month of them one by one would be slow.
 * `target` is an application or an address check.
 */
export const uptimeDays = pgTable(
  "uptime_days",
  {
    /** "2026-01-31", in UTC. */
    day: text("day").notNull(),
    target: uuid("target").notNull(),
    total: integer("total").notNull(),
    failed: integer("failed").notNull(),
    /** Answer times added up, for the average. */
    msSum: bigint("ms_sum", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.target, t.day] })],
);

/** Requests of each app added up, in slots of a minute, a quarter of an hour and two hours. */
export const trafficSlots = pgTable(
  "traffic_slots",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    /** Width of the slot in seconds. */
    step: integer("step").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    requests: integer("requests").notNull(),
    errors: integer("errors").notNull(),
    /** How many answers took how long. The limits are in traffic.ts of the server. */
    buckets: integer("buckets").array().notNull(),
  },
  (t) => [primaryKey({ columns: [t.applicationId, t.step, t.at] })],
);

/** Requests for each address, views of each page and where they came from, by the hour. */
export const trafficCounts = pgTable(
  "traffic_counts",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"path" | "page" | "source">().notNull(),
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    name: text("name").notNull(),
    requests: integer("requests").notNull(),
    errors: integer("errors").notNull(),
    buckets: integer("buckets").array().notNull(),
  },
  (t) => [primaryKey({ columns: [t.applicationId, t.kind, t.hour, t.name] })],
);

/** Places that get alerts. */
export const alertChannels = pgTable("alert_channels", {
  id: uuid("id").primaryKey().defaultRandom(),
  type: text("type").$type<"slack" | "discord" | "telegram" | "webhook">().notNull(),
  /** The part that is fine to show: the host, or the chat. */
  hint: text("hint").notNull(),
  /** Address or token, encrypted like environment variables. */
  secretEnc: text("secret_enc").notNull(),
  createdAt: createdAt(),
});

/** What is worth a message. */
export const alertRules = pgTable("alert_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind")
    .$type<
      | "down"
      | "deploy_failed"
      | "server_disk"
      | "server_memory"
      | "app_memory"
      | "app_cpu"
      | "app_errors"
      | "app_slow"
      | "log_line"
    >()
    .notNull(),
  /** Null: every project. */
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
  /** Null: every app. */
  applicationId: uuid("application_id").references(() => applications.id, { onDelete: "cascade" }),
  /** Percent, MB for the memory of an app, or milliseconds for slow answers. */
  threshold: real("threshold"),
  minutes: integer("minutes"),
  /** For "log_line": the text to look for. */
  text: text("text"),
  enabled: boolean("enabled").notNull().default(true),
  /** Channel ids. Null: all of them. */
  channels: jsonb("channels").$type<string[]>(),
  createdAt: createdAt(),
});

/** Things that went wrong: an app stopped answering, a deploy failed, the server is full. */
export const incidents = pgTable(
  "incidents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** One of IncidentKind in the shared package. */
    kind: text("kind").notNull(),
    /** Application or address check, or null for the server. */
    targetId: text("target_id"),
    title: text("title").notNull(),
    detail: text("detail"),
    /** The rule that opened it, when there is one. */
    ruleId: uuid("rule_id"),
    /** What people wrote about it afterwards. */
    note: text("note"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    /** Null while it is still going on. */
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [index("incidents_started_at_idx").on(t.startedAt)],
);
