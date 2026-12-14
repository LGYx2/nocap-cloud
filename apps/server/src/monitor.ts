// Monitoring without extra containers: once a minute Nocap reads CPU and memory of the server
// and of every service, asks each running app for an answer on its port, and writes one small
// row each to Postgres. Rows older than 7 days are deleted. Incidents (an app stopped
// answering, a deploy failed, the server is full) are recorded, and the alert rules decide which
// of them become a message.
import { and, eq, gt, inArray, isNotNull, isNull, lt, notInArray, sql } from "drizzle-orm";
import {
  addressChecks,
  applications,
  databases,
  deployments,
  incidents,
  metrics,
  trafficSlots,
  uptimeChecks,
  uptimeDays,
  type Database,
} from "@nocap/db";
import type { AlertRuleKind, IncidentKind, ServerStats } from "@nocap/shared";
import { UPTIME_DAYS } from "@nocap/shared";
import { Alerts, type AlertRule, type SendAlert } from "./alerts";
import type { Config } from "./config";
import type { LogStore } from "./log-store";
import { short, type Runtime } from "./runtime";
import { serverStats } from "./server-stats";
import { addSums, noSums, slowest, Traffic, type Sums } from "./traffic";

export interface CheckResult {
  ok: boolean;
  status: number | null;
  ms: number | null;
}
export type HttpCheck = (url: string) => Promise<CheckResult>;

interface Logger {
  error: (obj: unknown, msg?: string) => void;
}

export interface MonitorOptions {
  db: Database;
  config: Config;
  runtime: Runtime;
  log: Logger;
  logs?: LogStore;
  check?: HttpCheck;
  send?: SendAlert;
  stats?: () => Promise<ServerStats>;
}

const KEEP_METRICS_DAYS = 7;
const KEEP_INCIDENTS_DAYS = 30;
/** Failed checks in a row before an app counts as down, so one slow answer is not an alert. */
const DOWN_AFTER = 2;
/** After a line in a log sent an alert, the same rule stays silent for this long. */
const LOG_LINE_PAUSE_MS = 10 * 60_000;
/** With fewer requests than this, one bad answer would already be a high percent. */
const MIN_REQUESTS = 10;
const DAY = 86_400_000;

/** The UTC day of a moment, like "2026-01-31". */
export const dayOf = (date: Date) => date.toISOString().slice(0, 10);

interface AppRow {
  id: string;
  name: string;
  projectId: string;
  port: number | null;
  healthPath: string;
  status: string;
}

/** What an incident is about, to find the rules that care. */
interface Subject {
  id: string | null;
  projectId: string | null;
}

/** Does this rule watch this app, or this server when both are null? */
const watches = (rule: AlertRule, subject: Subject) =>
  (!rule.projectId || rule.projectId === subject.projectId) &&
  (!rule.applicationId || rule.applicationId === subject.id);

/** Any answer below 500 means the app is up; a 404 on "/" is still an app that answers. */
const httpCheck: HttpCheck = async (url) => {
  const started = performance.now();
  try {
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(8000) });
    await response.body?.cancel();
    return {
      ok: response.status < 500,
      status: response.status,
      ms: Math.round(performance.now() - started),
    };
  } catch {
    return { ok: false, status: null, ms: null };
  }
};

export class Monitor {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private ticks = 0;
  private since = new Date();
  private readonly failures = new Map<string, number>();
  private readonly check: HttpCheck;
  /** When each outside address was last checked. */
  private readonly checked = new Map<string, number>();
  private logsSince = new Date();
  readonly alerts: Alerts;
  private readonly traffic: Traffic;

  constructor(private readonly options: MonitorOptions) {
    this.check = options.check ?? httpCheck;
    this.traffic = new Traffic(options.db, options.runtime);
    this.alerts = new Alerts(options.db, options.config, options.log, options.send);
  }

  start(intervalMs = 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One round of sampling. Never throws: monitoring must not take the panel down. */
  async tick(now = new Date()): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.sample(now);
      this.ticks += 1;
      if (this.ticks % 60 === 1) await this.cleanup(now);
    } catch (err) {
      this.options.log.error({ err }, "monitoring round failed");
    } finally {
      this.busy = false;
    }
  }

  private async sample(now: Date): Promise<void> {
    const { db, config, runtime } = this.options;
    await runtime.rejoinNetworks().catch(() => undefined);
    const [server, stats, apps, dbs, addresses, rules] = await Promise.all([
      (this.options.stats ?? (() => serverStats(config.DATA_DIR)))(),
      runtime.stats().catch(() => null),
      db
        .select({
          id: applications.id,
          name: applications.name,
          projectId: applications.projectId,
          port: applications.port,
          healthPath: applications.healthPath,
          status: applications.status,
        })
        .from(applications),
      db.select({ id: databases.id }).from(databases),
      db.select().from(addressChecks),
      this.alerts.rules(),
    ]);

    const rows = [
      {
        at: now,
        target: "server",
        cpu: Math.round(server.load * 1000) / 10,
        memory: server.memory.used,
      },
    ];
    for (const app of apps) {
      // App containers are nocap-<app>-<deployment>; during a switch there can be two.
      const own = (stats ?? []).filter((s) => s.name.startsWith(`nocap-${short(app.id)}-`));
      if (own.length === 0) continue;
      rows.push({
        at: now,
        target: app.id,
        cpu: own.reduce((sum, s) => sum + s.cpu, 0),
        memory: own.reduce((sum, s) => sum + s.memory, 0),
      });
    }
    for (const { id } of dbs) {
      const own = (stats ?? []).find((s) => s.name === `nocap-db-${short(id)}`);
      if (own) rows.push({ at: now, target: id, cpu: own.cpu, memory: own.memory });
    }
    await db.insert(metrics).values(rows);

    // Without Docker nothing can answer, and that is not the apps' fault.
    if (stats) await this.checkApps(apps, rules, now);
    await this.checkAddresses(addresses, rules, now);
    await this.options.logs?.collect([
      ...apps.map(({ id }) => ({ id, kind: "app" as const })),
      ...dbs.map(({ id }) => ({ id, kind: "database" as const })),
    ]);
    // Without Traefik there is nothing to count. The rest of the round goes on.
    await this.traffic
      .collect(apps, now)
      .catch((err: unknown) => this.options.log.error({ err }, "could not count requests"));
    await this.logLines(apps, rules, now);
    await this.failedDeployments(rules, now);
    await this.limits(server, apps, rules, now);
  }

  private async checkApps(apps: AppRow[], rules: AlertRule[], now: Date): Promise<void> {
    const { db } = this.options;
    const running = apps.filter((app) => app.status === "running");
    const results = await Promise.all(
      running.map(async (app) => ({
        app,
        result: await this.check(
          `http://nocap-${short(app.id)}:${app.port ?? 3000}${app.healthPath}`,
        ),
      })),
    );
    if (results.length > 0) {
      await db.insert(uptimeChecks).values(
        results.map(({ app, result }) => ({
          at: now,
          applicationId: app.id,
          ok: result.ok,
          status: result.status,
          ms: result.ms,
        })),
      );
    }
    await this.answers(
      "app_down",
      results.map(({ app, result }) => ({
        id: app.id,
        projectId: app.projectId,
        name: app.name,
        where: `on port ${app.port ?? 3000}`,
        result,
      })),
      // An app someone stopped or deleted is not "down" any more.
      running.map((app) => app.id),
      rules,
      now,
    );
  }

  private async checkAddresses(
    all: Array<typeof addressChecks.$inferSelect>,
    rules: AlertRule[],
    now: Date,
  ): Promise<void> {
    // Half a minute of room, because rounds do not start exactly a minute apart.
    const due = all.filter(
      (c) => now.getTime() - (this.checked.get(c.id) ?? 0) >= c.everyMinutes * 60_000 - 30_000,
    );
    const results = await Promise.all(
      due.map(async (c) => {
        this.checked.set(c.id, now.getTime());
        return {
          id: c.id,
          projectId: c.projectId,
          name: c.url.replace(/^https?:\/\//, ""),
          where: "",
          result: await this.check(c.url),
        };
      }),
    );
    await this.answers(
      "address_down",
      results,
      all.map((c) => c.id),
      rules,
      now,
    );
  }

  /** Counts the answers of a round, and opens and closes incidents from them. */
  private async answers(
    kind: "app_down" | "address_down",
    results: Array<Subject & { id: string; name: string; where: string; result: CheckResult }>,
    existing: string[],
    rules: AlertRule[],
    now: Date,
  ): Promise<void> {
    const { db } = this.options;
    if (results.length > 0) {
      await db
        .insert(uptimeDays)
        .values(
          results.map(({ id, result }) => ({
            day: dayOf(now),
            target: id,
            total: 1,
            failed: result.ok ? 0 : 1,
            msSum: result.ok ? (result.ms ?? 0) : 0,
          })),
        )
        .onConflictDoUpdate({
          target: [uptimeDays.target, uptimeDays.day],
          set: {
            total: sql`${uptimeDays.total} + 1`,
            failed: sql`${uptimeDays.failed} + excluded.failed`,
            msSum: sql`${uptimeDays.msSum} + excluded.ms_sum`,
          },
        });
    }

    const open = await db
      .select({ id: incidents.id, targetId: incidents.targetId })
      .from(incidents)
      .where(and(eq(incidents.kind, kind), isNull(incidents.resolvedAt)));

    for (const { id, projectId, name, where, result } of results) {
      const subject = { id, projectId };
      const incident = open.find((row) => row.targetId === id);
      if (result.ok) {
        this.failures.delete(id);
        if (incident) {
          await this.resolve(incident.id, `${name} is answering again.`, rules, subject, now);
        }
        continue;
      }
      const count = (this.failures.get(id) ?? 0) + 1;
      this.failures.set(id, count);
      if (count >= DOWN_AFTER && !incident) {
        const place = where ? ` ${where}` : "";
        await this.open(
          {
            kind,
            targetId: id,
            title: `${name} is not answering`,
            detail: result.status
              ? `It answers with HTTP ${result.status}${place}.`
              : `No answer${place}.`,
          },
          rules,
          subject,
          now,
        );
      }
    }

    const stale = open.filter((row) => !row.targetId || !existing.includes(row.targetId));
    if (stale.length > 0) {
      await db
        .update(incidents)
        .set({ resolvedAt: now })
        .where(
          inArray(
            incidents.id,
            stale.map((row) => row.id),
          ),
        );
    }
  }

  private async failedDeployments(rules: AlertRule[], now: Date): Promise<void> {
    const { db } = this.options;
    const failed = await db
      .select({
        applicationId: deployments.applicationId,
        error: deployments.error,
        name: applications.name,
        projectId: applications.projectId,
      })
      .from(deployments)
      .innerJoin(applications, eq(applications.id, deployments.applicationId))
      .where(and(eq(deployments.status, "failed"), gt(deployments.finishedAt, this.since)));
    this.since = now;
    for (const row of failed) {
      // A failed deploy is an event, not a state: it is recorded as already over.
      await this.open(
        {
          kind: "deploy_failed",
          targetId: row.applicationId,
          title: `Deployment of ${row.name} failed`,
          detail: row.error,
          over: true,
        },
        rules,
        { id: row.applicationId, projectId: row.projectId },
        now,
      );
    }
  }

  /** Rules with a limit: server memory and disk, and the memory and CPU of apps. */
  private async limits(
    server: ServerStats,
    apps: AppRow[],
    rules: AlertRule[],
    now: Date,
  ): Promise<void> {
    const { db } = this.options;
    const share = (part: { used: number; total: number } | null) =>
      part && part.total > 0 ? (part.used / part.total) * 100 : 0;
    const active = rules.filter((rule) => rule.enabled && rule.threshold != null);

    // A rule someone changed, switched off or deleted has nothing open any more.
    await db
      .update(incidents)
      .set({ resolvedAt: now })
      .where(
        and(
          isNull(incidents.resolvedAt),
          isNotNull(incidents.ruleId),
          active.length
            ? notInArray(
                incidents.ruleId,
                active.map((rule) => rule.id),
              )
            : undefined,
        ),
      );
    if (active.length === 0) return;
    const open = await db.select().from(incidents).where(isNull(incidents.resolvedAt));

    for (const rule of active) {
      const limit = rule.threshold ?? 0;
      const check = async (
        kind: IncidentKind,
        subject: Subject,
        state: { high: boolean; low: boolean },
        title: string,
        detail: string,
      ) => {
        const incident = open.find(
          (row) =>
            row.kind === kind &&
            row.targetId === subject.id &&
            // Incidents from before there were rules have none.
            (row.ruleId === rule.id || row.ruleId === null),
        );
        if (state.high && !incident) {
          await this.open(
            { kind, targetId: subject.id, title, detail, ruleId: rule.id },
            [rule],
            subject,
            now,
          );
        } else if (state.low && incident) {
          await this.resolve(incident.id, `${title}: back to normal.`, [rule], subject, now);
        }
      };

      if (rule.kind === "server_memory" || rule.kind === "server_disk") {
        const disk = rule.kind === "server_disk";
        const value = share(disk ? server.disk : server.memory);
        await check(
          rule.kind,
          { id: null, projectId: null },
          // A few points below the limit, so a value sitting on the line does not flap.
          { high: value >= limit, low: value < limit - 4 },
          `Server ${disk ? "disk" : "memory"} is almost full`,
          `${Math.round(value)}% of ${disk ? "the disk" : "memory"} is in use.`,
        );
      } else if (rule.kind === "app_memory" || rule.kind === "app_cpu") {
        const memory = rule.kind === "app_memory";
        const bar = memory ? limit * 1024 * 1024 : limit;
        const minutes = rule.minutes ?? 5;
        const own = apps.filter((app) => watches(rule, app));
        if (own.length === 0) continue;
        const column = memory ? metrics.memory : metrics.cpu;
        const rows = await db
          .select({
            target: metrics.target,
            lowest: sql<number>`min(${column})`.mapWith(Number),
            highest: sql<number>`max(${column})`.mapWith(Number),
            count: sql<number>`count(*)`.mapWith(Number),
          })
          .from(metrics)
          .where(
            and(
              gt(metrics.at, new Date(now.getTime() - minutes * 60_000 + 30_000)),
              inArray(
                metrics.target,
                own.map((app) => app.id),
              ),
            ),
          )
          .groupBy(metrics.target);
        for (const app of own) {
          const row = rows.find((item) => item.target === app.id);
          await check(
            rule.kind,
            app,
            {
              // Every reading of those minutes, and one may be missing.
              high: Boolean(row && row.lowest >= bar && row.count >= Math.max(1, minutes - 1)),
              low: !row || row.highest < bar * 0.95,
            },
            memory
              ? `${app.name} uses more than ${limit} MB of memory`
              : `${app.name} uses more than ${limit}% of a CPU core`,
            `For ${minutes} ${minutes === 1 ? "minute" : "minutes"} in a row.`,
          );
        }
      } else if (rule.kind === "app_errors" || rule.kind === "app_slow") {
        const minutes = rule.minutes ?? 5;
        const own = apps.filter((app) => watches(rule, app));
        if (own.length === 0) continue;
        const rows = await db
          .select()
          .from(trafficSlots)
          .where(
            and(
              eq(trafficSlots.step, 60),
              gt(trafficSlots.at, new Date(now.getTime() - (minutes + 1) * 60_000)),
              inArray(
                trafficSlots.applicationId,
                own.map((app) => app.id),
              ),
            ),
          );
        const within = `in the last ${minutes === 1 ? "minute" : `${minutes} minutes`}`;
        for (const app of own) {
          const sums = rows
            .filter((row) => row.applicationId === app.id)
            .reduce<Sums>(addSums, noSums());
          const errors = rule.kind === "app_errors";
          const value = errors
            ? (sums.errors / Math.max(1, sums.requests)) * 100
            : (slowest(sums.buckets) ?? 0);
          await check(
            rule.kind,
            app,
            {
              high: sums.requests >= MIN_REQUESTS && value > limit,
              low: value <= limit,
            },
            errors ? `More than ${limit}% of requests to ${app.name} fail` : `${app.name} is slow`,
            errors
              ? `${sums.errors} of ${sums.requests} requests ${within}.`
              : `The slowest 5% took ${Math.round(value)} ms or more ${within}.`,
          );
        }
      }
    }
  }

  /** Looks for the text of "log_line" rules in what was written since the last round. */
  private async logLines(apps: AppRow[], rules: AlertRule[], now: Date): Promise<void> {
    const { db, logs } = this.options;
    const since = this.logsSince;
    this.logsSince = now;
    if (!logs) return;
    for (const rule of rules) {
      if (rule.kind !== "log_line" || !rule.enabled || !rule.text) continue;
      const own = apps.filter((app) => watches(rule, app));
      const { lines } = await logs.search({
        services: own.map((app) => app.id),
        since,
        text: rule.text,
        limit: 200,
      });
      if (lines.length === 0) continue;
      const recent = await db
        .select({ targetId: incidents.targetId })
        .from(incidents)
        .where(
          and(
            eq(incidents.ruleId, rule.id),
            gt(incidents.startedAt, new Date(now.getTime() - LOG_LINE_PAUSE_MS)),
          ),
        );
      for (const app of own) {
        const line = lines.find((item) => item.service === app.id);
        if (!line || recent.some((row) => row.targetId === app.id)) continue;
        await this.open(
          {
            kind: "log_line",
            targetId: app.id,
            title: `${app.name} wrote “${rule.text}” in its log`,
            detail: line.text.slice(0, 300),
            ruleId: rule.id,
            over: true,
          },
          [rule],
          app,
          now,
        );
      }
    }
  }

  private async open(
    incident: {
      kind: IncidentKind;
      targetId: string | null;
      title: string;
      detail: string | null;
      ruleId?: string;
      /** An event, not a state: it is over as soon as it is recorded. */
      over?: boolean;
    },
    rules: AlertRule[],
    subject: Subject,
    now: Date,
  ): Promise<void> {
    const { over = false, ...values } = incident;
    await this.options.db
      .insert(incidents)
      .values({ ...values, startedAt: now, resolvedAt: over ? now : null });
    await this.notify(
      incident.kind,
      `${incident.title}.${incident.detail ? ` ${incident.detail}` : ""}`,
      over ? "event" : "open",
      rules,
      subject,
      now,
    );
  }

  private async resolve(
    id: string,
    text: string,
    rules: AlertRule[],
    subject: Subject,
    now: Date,
  ): Promise<void> {
    const [row] = await this.options.db
      .update(incidents)
      .set({ resolvedAt: now })
      .where(eq(incidents.id, id))
      .returning({ kind: incidents.kind });
    const kind = (row?.kind ?? "app_down") as IncidentKind;
    await this.notify(kind, text, "resolved", rules, subject, now);
  }

  private async notify(
    kind: IncidentKind,
    text: string,
    state: "open" | "resolved" | "event",
    rules: AlertRule[],
    subject: Subject,
    now: Date,
  ): Promise<void> {
    const wanted: AlertRuleKind = kind === "app_down" || kind === "address_down" ? "down" : kind;
    const own = rules.filter((rule) => rule.kind === wanted && watches(rule, subject));
    await this.alerts.notify(own, { text, event: kind, state }, now);
  }

  private async cleanup(now: Date): Promise<void> {
    const { db } = this.options;
    const old = new Date(now.getTime() - KEEP_METRICS_DAYS * DAY);
    await db
      .delete(uptimeDays)
      .where(lt(uptimeDays.day, dayOf(new Date(now.getTime() - UPTIME_DAYS * DAY))));
    if (this.options.logs) {
      const [apps, dbs] = await Promise.all([
        db.select({ id: applications.id }).from(applications),
        db.select({ id: databases.id }).from(databases),
      ]);
      await this.options.logs.cleanup(
        [...apps, ...dbs].map(({ id }) => id),
        now,
      );
    }
    await this.traffic.cleanup(now);
    await db.delete(metrics).where(lt(metrics.at, old));
    await db.delete(uptimeChecks).where(lt(uptimeChecks.at, old));
    await db
      .delete(incidents)
      .where(
        and(
          isNotNull(incidents.resolvedAt),
          lt(incidents.startedAt, new Date(now.getTime() - KEEP_INCIDENTS_DAYS * DAY)),
        ),
      );
  }
}
