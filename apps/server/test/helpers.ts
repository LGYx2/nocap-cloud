import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { FastifyInstance } from "fastify";
import { migrationsFolder, schema, sessions, type Database } from "@nocap/db";
import { buildApp } from "../src/app";
import { loadConfig } from "../src/config";
import { DatabaseService } from "../src/databases";
import { Deployer } from "../src/deployer";
import type { Lookup } from "../src/dns";
import { DomainService } from "../src/domains";
import { GitService } from "../src/git";
import { Certificates } from "../src/certificates";
import { LogStore } from "../src/log-store";
import { Monitor, type CheckResult } from "../src/monitor";
import { fakeGitHosts } from "./fake-git";
import { FakeRuntime } from "./fake-runtime";

export interface TestContext {
  app: FastifyInstance;
  db: Database;
  dataDir: string;
  runtime: FakeRuntime;
  deployer: Deployer;
  databases: DatabaseService;
  monitor: Monitor;
  domains: DomainService;
  /** What DNS says about a domain. Without an entry it points to 203.0.113.10. */
  dns: Map<string, Lookup | null>;
  /** Add a part of an app's address (its short id) to make its uptime checks fail. */
  down: Set<string>;
  /** Messages the monitor sent to the alert webhook. */
  alerts: Array<Record<string, unknown>>;
  /** The address each alert went to. */
  sentTo: string[];
  /** Share of server memory and disk in use, as the monitor sees it. */
  server: { memory: number; disk: number };
  gitCalls: ReturnType<typeof fakeGitHosts>["calls"];
  close: () => Promise<void>;
}

/** A full app on an in-memory Postgres (PGlite) with all migrations applied. */
export async function createTestApp(env: Record<string, string> = {}): Promise<TestContext> {
  const client = new PGlite();
  const pglite = drizzle(client, { schema });
  await migrate(pglite, { migrationsFolder });
  const db = pglite as unknown as Database;

  const dataDir = await mkdtemp(join(tmpdir(), "nocap-test-"));
  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: "pglite://memory",
    NOCAP_VERSION: "test",
    NOCAP_SECRET: "test-secret-that-is-at-least-32-characters",
    DATA_DIR: dataDir,
    ROUTES_DIR: join(dataDir, "routes"),
    ...env,
  });
  const runtime = new FakeRuntime();
  const hosts = fakeGitHosts();
  const git = new GitService(db, config, hosts.fetch);
  const quiet = { info: () => {}, error: () => {} };
  const logs = new LogStore(runtime, config);
  const databases = new DatabaseService({ db, config, runtime, logs, log: quiet });
  // Apps answer unless a test says otherwise; alerts are collected instead of sent.
  const down = new Set<string>();
  const alerts: Array<Record<string, unknown>> = [];
  const sentTo: string[] = [];
  const certificates = new Certificates(async (hostname) =>
    hostname.startsWith("new.")
      ? { validTo: null, error: "No valid certificate yet" }
      : { validTo: new Date(Date.now() + 41.5 * 86_400_000), error: null },
  );
  const dns: TestContext["dns"] = new Map();
  const domains = new DomainService({
    ...{ db, config, certificates, log: quiet },
    dns: async (hostname) => {
      const known = dns.get(hostname);
      return known === undefined ? { v4: ["203.0.113.10"], v6: [] } : known;
    },
  });
  const deployer = new Deployer({
    ...{ db, config, runtime, git, databases, logs, domains },
    log: quiet,
    settleMs: 0,
    moveMs: 0,
  });
  const server = { memory: 0.4, disk: 0.3 };
  const monitor = new Monitor({
    db,
    config,
    runtime,
    logs,
    log: quiet,
    check: async (url): Promise<CheckResult> =>
      [...down].some((part) => url.includes(part))
        ? { ok: false, status: null, ms: null }
        : { ok: true, status: 200, ms: 12 },
    send: async (url, body) => {
      if (url.includes("broken")) throw new Error(`Cannot reach ${url}`);
      alerts.push(body);
      sentTo.push(url);
    },
    stats: async () => ({
      hostname: "test",
      platform: "Linux",
      cpus: 4,
      load: 0.25,
      memory: { total: 8e9, used: 8e9 * server.memory },
      disk: { total: 80e9, used: 80e9 * server.disk },
      uptime: 1000,
    }),
  });
  const app = await buildApp({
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
  });
  await app.ready();

  return {
    app,
    db,
    dataDir,
    runtime,
    deployer,
    databases,
    monitor,
    domains,
    dns,
    down,
    alerts,
    sentTo,
    server,
    gitCalls: hosts.calls,
    close: async () => {
      await deployer.idle();
      await databases.idle();
      await app.close();
      await client.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

export const admin = {
  name: "Test Admin",
  email: "admin@example.com",
  password: "correct horse battery",
};

/** Confirms every open session, as if the person had just used their passkey. */
export async function confirm(t: TestContext): Promise<void> {
  const now = new Date();
  await t.db.update(sessions).set({ confirmedAt: now, confirmationUnusedAt: now });
}

/** All cookies from a response, to act like the same browser in the next request. */
export function cookies(setCookie: string | string[] | undefined): string {
  return [setCookie ?? []]
    .flat()
    .map((header) => header.split(";")[0])
    .join("; ");
}

/** Returns the session cookie from a response as a `name=value` string for the next request. */
export function sessionCookie(setCookie: string | string[] | undefined): string {
  const header = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!header) throw new Error("No set-cookie header");
  const pair = header.split(";")[0];
  if (!pair) throw new Error("Malformed set-cookie header");
  return pair;
}
