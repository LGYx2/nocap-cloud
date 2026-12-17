// Domains: where they point, if they have HTTPS, and the routes that bring visitors to the apps.
import { and, eq } from "drizzle-orm";
import { applications, deployments, domains, type Database } from "@nocap/db";
import type { Certificates } from "./certificates";
import type { Config } from "./config";
import { pointing, readDns, type ReadDns } from "./dns";
import { traefikRoutes, writeRoutes, type Target } from "./routes-file";
import { containerName } from "./runtime";

export type DomainRow = typeof domains.$inferSelect;

export interface DomainServiceOptions {
  db: Database;
  config: Config;
  certificates: Certificates;
  log: { error: (obj: unknown, msg?: string) => void };
  dns?: ReadDns;
}

const MINUTE = 60_000;
/** Let's Encrypt allows five failed tries an hour for a domain. */
const RETRY_CERTIFICATE_MS = 20 * MINUTE;

/** How long a result holds. New domains are looked at every minute, settled ones every hour. */
export function checkEvery(row: DomainRow, now: number): number {
  if (row.pointsHere && row.hasCertificate) return 60 * MINUTE;
  return now - row.createdAt.getTime() < 24 * 60 * MINUTE ? 0 : 10 * MINUTE;
}

export class DomainService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  /** Versions that took over since the start. The database says so only when the deploy is done. */
  private readonly moved = new Map<string, Target>();
  private writing: Promise<void> = Promise.resolve();
  private attempt = 0;
  private attemptAt = Date.now();

  constructor(private readonly options: DomainServiceOptions) {}

  async start(): Promise<void> {
    await this.write().catch((err: unknown) =>
      this.options.log.error({ err }, "the routes of the apps could not be written"),
    );
    void this.tick();
    this.timer = setInterval(() => void this.tick(), MINUTE);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Sends an app's visitors to a new container. */
  async moveTo(applicationId: string, target: Target): Promise<void> {
    const before = this.moved.get(applicationId);
    this.moved.set(applicationId, target);
    try {
      await this.write();
    } catch (err) {
      if (before) this.moved.set(applicationId, before);
      else this.moved.delete(applicationId);
      throw err;
    }
  }

  /** Writes the routes again, after a domain or an app changed. One write at a time, in order. */
  write(): Promise<void> {
    const next = this.writing.then(() => this.writeNow());
    this.writing = next.catch(() => undefined);
    return next;
  }

  private async writeNow(): Promise<void> {
    const { db, config } = this.options;
    if (!config.ROUTES_DIR) return;
    const [rows, live] = await Promise.all([
      db.select().from(domains).orderBy(domains.createdAt),
      db
        .select({
          id: deployments.id,
          applicationId: deployments.applicationId,
          port: deployments.port,
          appPort: applications.port,
        })
        .from(deployments)
        .innerJoin(applications, eq(applications.id, deployments.applicationId))
        .where(eq(deployments.status, "running")),
    ]);
    const targets = new Map<string, Target>(
      live.map((d) => [
        d.applicationId,
        { container: containerName(d.applicationId, d.id), port: d.port ?? d.appPort ?? 3000 },
      ]),
    );
    for (const [id, target] of this.moved) targets.set(id, target);
    const routed = rows.map((row) => ({ ...row, certificate: row.pointedAt !== null }));
    await writeRoutes(config.ROUTES_DIR, traefikRoutes(routed, targets, this.attempt));
  }

  /** Looks up one domain now and saves what it found. */
  async check(row: DomainRow, now = new Date()): Promise<DomainRow> {
    const { db, config, certificates } = this.options;
    const found = await (this.options.dns ?? readDns)(row.hostname);
    // No answer from DNS is not news about the domain: keep what was known.
    const at = found
      ? pointing(found, config.NOCAP_SERVER_IP || null)
      : { here: row.pointsHere, elsewhere: row.pointsTo, ipv6: row.ipv6 };
    const certificate = at.here ? await certificates.get(row.hostname) : null;
    const [saved] = await db
      .update(domains)
      .set({
        checkedAt: now,
        pointsHere: at.here,
        pointsTo: at.elsewhere,
        ipv6: at.ipv6,
        hasCertificate: Boolean(certificate?.validTo),
        pointedAt: row.pointedAt ?? (at.here ? now : null),
      })
      .where(eq(domains.id, row.id))
      .returning();
    if (!saved) return row; // deleted in the meantime
    // From now on Traefik may ask for the certificate.
    if (!row.pointedAt && saved.pointedAt) await this.write();
    return saved;
  }

  /** One round. Never throws: it must not take the panel down. */
  async tick(now = new Date()): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const rows = await this.options.db.select().from(domains);
      const due = rows.filter(
        (row) =>
          !row.checkedAt ||
          now.getTime() - row.checkedAt.getTime() >= checkEvery(row, now.getTime()),
      );
      for (let i = 0; i < due.length; i += 10) {
        await Promise.all(due.slice(i, i + 10).map((row) => this.check(row, now)));
      }
      if (now.getTime() - this.attemptAt < RETRY_CERTIFICATE_MS) return;
      this.attemptAt = now.getTime();
      const [missing] = await this.options.db
        .select({ id: domains.id })
        .from(domains)
        .where(and(eq(domains.pointsHere, true), eq(domains.hasCertificate, false)))
        .limit(1);
      if (missing) {
        this.attempt = now.getTime();
        await this.write();
      }
    } catch (err) {
      this.options.log.error({ err }, "checking domains failed");
    } finally {
      this.busy = false;
    }
  }
}
