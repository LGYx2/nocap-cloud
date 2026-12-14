import { createHmac } from "node:crypto";
import { asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import { auditLogs, settings, type Database } from "@nocap/db";
import type { ActivityCheck } from "@nocap/shared";

export interface AuditEntry {
  action: string;
  userId?: string | null;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
  ip?: string;
}

type Row = typeof auditLogs.$inferSelect;
type Hashed = Pick<
  Row,
  "action" | "userId" | "targetType" | "targetId" | "metadata" | "ip" | "createdAt"
>;

/**
 * Each entry stores a keyed hash of itself and the entry before it. Someone who edits or removes
 * entries in the database cannot make the hashes fit again without the master key, which is not in
 * the database. The newest hash is also kept in settings, so removing the last entries shows too.
 * It does not stop someone who controls the whole server: they can read the key.
 */
interface Chain {
  key: string | null;
  /** Writes wait for each other, because every entry needs the hash of the one before it. */
  tail: Promise<unknown>;
}
const chains = new WeakMap<Database, Chain>();
const HEAD_KEY = "audit_head";

export function setUpAudit(db: Database, secret: string | undefined): void {
  const key = secret ? createHmac("sha256", secret).update("nocap-audit").digest("hex") : null;
  chains.set(db, { key, tail: Promise.resolve() });
}

/** JSON with sorted keys: Postgres does not keep the order of keys in a jsonb column. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const entryHash = (key: string, previous: string, row: Hashed) =>
  createHmac("sha256", key)
    .update(
      stable([
        previous,
        row.action,
        row.userId,
        row.targetType,
        row.targetId,
        row.metadata,
        row.ip,
        row.createdAt.toISOString(),
      ]),
    )
    .digest("hex");

async function write(db: Database, key: string | null, entry: AuditEntry): Promise<void> {
  const row: Hashed = {
    action: entry.action,
    userId: entry.userId ?? null,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    // Through JSON once, so what is hashed is exactly what the database gives back.
    metadata: entry.metadata ? (JSON.parse(JSON.stringify(entry.metadata)) as unknown) : null,
    ip: entry.ip ?? null,
    createdAt: new Date(),
  };
  if (!key) {
    await db.insert(auditLogs).values(row);
    return;
  }
  await db.transaction(async (tx) => {
    // The reset command writes from its own process, so the lock lives in the database.
    await tx.execute(sql`select pg_advisory_xact_lock(7201)`);
    const [last] = await tx
      .select({ hash: auditLogs.hash })
      .from(auditLogs)
      .where(isNotNull(auditLogs.hash))
      .orderBy(desc(auditLogs.seq))
      .limit(1);
    const hash = entryHash(key, last?.hash ?? "", row);
    await tx.insert(auditLogs).values({ ...row, hash });
    await tx
      .insert(settings)
      .values({ key: HEAD_KEY, value: hash })
      .onConflictDoUpdate({ target: settings.key, set: { value: hash } });
  });
}

/** Writes one line to the audit log. Never throws: a failed audit write must not break a request. */
export async function audit(
  db: Database,
  entry: AuditEntry,
  log?: { error: (obj: unknown, msg: string) => void },
): Promise<void> {
  const chain = chains.get(db) ?? { key: null, tail: Promise.resolve() };
  const job = chain.tail.then(() => write(db, chain.key, entry));
  chain.tail = job.catch(() => undefined);
  try {
    await job;
  } catch (err) {
    log?.error({ err, action: entry.action }, "audit log write failed");
  }
}

/** Recomputes every hash in order. Entries from before the chain existed have none. */
export async function checkAudit(db: Database): Promise<ActivityCheck> {
  const chain = chains.get(db);
  const key = chain?.key;
  if (!chain || !key) return { ok: true, checked: 0, brokenAt: null };
  // Reads in one snapshot, so an entry written meanwhile does not look like a break.
  return db.transaction(
    async (tx) => {
      let previous = "";
      let checked = 0;
      let lastSeq: number | null = null;
      const rows = await tx
        .select()
        .from(auditLogs)
        .where(isNotNull(auditLogs.hash))
        .orderBy(asc(auditLogs.seq));
      for (const row of rows) {
        if (entryHash(key, previous, row) !== row.hash) {
          return { ok: false, checked, brokenAt: row.seq };
        }
        previous = row.hash;
        checked += 1;
        lastSeq = row.seq;
      }
      const [head] = await tx.select().from(settings).where(eq(settings.key, HEAD_KEY));
      const complete = (head?.value ?? "") === previous;
      return { ok: complete, checked, brokenAt: complete ? null : (lastSeq ?? 0) };
    },
    { isolationLevel: "repeatable read" },
  );
}
