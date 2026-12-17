// Traffic without a script in anyone's site: Traefik writes one line for each request, and once a
// minute Nocap adds those lines up. Only the sums are kept. The address of a visitor is never
// written down, not even in Traefik's own log (see infra/docker-compose.yml).
import { and, eq, lt, or, sql } from "drizzle-orm";
import { settings, trafficCounts, trafficSlots, type Database } from "@nocap/db";
import { short, type Runtime } from "./runtime";

/** Upper ends in milliseconds. The last bucket has no end. Finer where most answers are. */
const BOUNDS = [
  5, 10, 15, 20, 30, 40, 60, 80, 100, 150, 200, 300, 400, 600, 800, 1000, 1500, 2000, 3000, 5000,
  10_000,
];

export interface Sums {
  requests: number;
  errors: number;
  /** How many answers took how long. */
  buckets: number[];
}

export const noSums = (): Sums => ({
  requests: 0,
  errors: 0,
  buckets: Array.from({ length: BOUNDS.length + 1 }, () => 0),
});

export function addSums(into: Sums, from: Sums): Sums {
  into.requests += from.requests;
  into.errors += from.errors;
  from.buckets.forEach((count, i) => (into.buckets[i] = (into.buckets[i] ?? 0) + count));
  return into;
}

/** The time that 95 of 100 answers stayed under. Null when nothing was timed. */
export function slowest(buckets: number[]): number | null {
  const total = buckets.reduce((sum, count) => sum + count, 0);
  if (total === 0) return null;
  let left = total * 0.95;
  for (const [i, count] of buckets.entries()) {
    if (count > 0 && left <= count) {
      const from = BOUNDS[i - 1] ?? 0;
      const to = BOUNDS[i];
      return to === undefined ? from : Math.max(1, Math.round(from + (left / count) * (to - from)));
    }
    left -= count;
  }
  return BOUNDS.at(-1) ?? null;
}

/** Slot widths in seconds, one for each range of the charts, and how long they are kept. */
export const STEPS = [
  { step: 60, keepMs: 2 * 3_600_000 },
  { step: 900, keepMs: 26 * 3_600_000 },
  { step: 7200, keepMs: 8 * 86_400_000 },
] as const;

const HOUR = 3_600_000;
/** Scanners ask for thousands of made-up addresses. What does not fit is only in the totals. */
const MAX_NAMES = 300;
const MAX_NAME_LENGTH = 200;
const POSITION = "traffic_position";

const STATIC =
  /\.(avif|bmp|css|eot|gif|ico|jpe?g|js|json|map|mjs|mp[34]|otf|png|svg|ttf|txt|wasm|webmanifest|webp|woff2?|xml)$/i;
const BOT =
  /bot|crawl|spider|slurp|preview|monitor|uptime|curl|wget|python|go-http|headless|facebookexternalhit/i;

export interface Visit {
  /** When, in milliseconds. */
  at: number;
  /** Docker's own time for the line, to know where to go on. */
  stamp: string;
  /** "nocap-0a1b2c3d", the router of one app. */
  router: string;
  error: boolean;
  /** Null for connections that stay open, where the time says nothing. */
  ms: number | null;
  /** The address without numbers and ids in it. Null for files, and for what does not exist. */
  path: string | null;
  /** Host and address, when a person opened a page. */
  page: string | null;
  /** The site they came from. "" when they came straight here. */
  source: string | null;
}

const ID_PART = /^(\d+|[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{16,}|(?=[\w-]*\d)[\w-]{20,})$/i;

/** "/orders/1042/items" becomes "/orders/:id/items", so that one page is one row. */
export const pathPattern = (path: string) =>
  path
    .split("/")
    .map((part) => (ID_PART.test(part) ? ":id" : part))
    .join("/");

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

/** Reads one line of Traefik's log. Null for everything that is not a request to an app. */
export function readVisit(line: string): Visit | null {
  const space = line.indexOf(" ");
  const stamp = line.slice(0, space);
  const at = Date.parse(stamp);
  if (Number.isNaN(at) || line[space + 1] !== "{") return null;
  let entry: Record<string, unknown>;
  try {
    entry = JSON.parse(line.slice(space + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const text = (key: string) => (typeof entry[key] === "string" ? (entry[key] as string) : "");
  const router = /^(nocap-[0-9a-f]{8})(?:-[0-9a-f]{8}@file|@docker)$/.exec(text("RouterName"))?.[1];
  if (!router) return null;

  const status = Number(entry.DownstreamStatus) || 0;
  const type = text("downstream_Content-Type");
  const found = status < 400 || status >= 500;
  // Postgres does not store the zero character, and an address has no use for it.
  const raw = (text("RequestPath").split("?", 1)[0] || "/").replaceAll("\0", "");
  const path = raw.slice(0, MAX_NAME_LENGTH);
  const host = text("RequestHost").toLowerCase().slice(0, 253);
  const opened =
    text("RequestMethod") === "GET" &&
    (status === 200 || status === 304) &&
    (type.startsWith("text/html") || (status === 304 && !STATIC.test(path))) &&
    !BOT.test(text("request_User-Agent"));
  const referer = text("request_Referer");
  const from = referer ? hostOf(referer) : "";
  const open = status === 101 || type.startsWith("text/event-stream");
  return {
    at,
    stamp,
    router,
    error: status >= 500,
    ms: open ? null : Number(entry.Duration) / 1e6 || 0,
    path: found && !open && !STATIC.test(path) ? pathPattern(path) : null,
    page: opened ? `${host}${path}` : null,
    // Going from one page to the next inside the same site is not a new visitor.
    source: opened && from !== host.replace(/^www\./, "") ? from : null,
  };
}

type CountKind = "path" | "page" | "source";

export class Traffic {
  /** Names already counted this hour, for the limit on how many there can be. */
  private names = new Map<string, Set<string>>();
  private hour = 0;

  constructor(
    private readonly db: Database,
    private readonly runtime: Runtime,
  ) {}

  /** Adds up what came in since the last time. */
  async collect(apps: Array<{ id: string }>, now = new Date()): Promise<void> {
    const [saved] = await this.db.select().from(settings).where(eq(settings.key, POSITION));
    const last = typeof saved?.value === "string" ? saved.value : "";
    const byRouter = new Map(apps.map(({ id }) => [`nocap-${short(id)}`, id]));
    const slots = new Map<string, typeof trafficSlots.$inferInsert & Sums>();
    const counts = new Map<string, typeof trafficCounts.$inferInsert & Sums>();
    let newest = last;

    const add = (sums: Sums, visit: Visit) => {
      sums.requests += 1;
      if (visit.error) sums.errors += 1;
      if (visit.ms === null) return;
      const found = BOUNDS.findIndex((end) => (visit.ms ?? 0) <= end);
      const i = found < 0 ? BOUNDS.length : found;
      sums.buckets[i] = (sums.buckets[i] ?? 0) + 1;
    };

    await this.runtime.proxyLogs(last || new Date(now.getTime() - HOUR).toISOString(), (line) => {
      const visit = readVisit(line);
      // Docker's times all have the same length, so they compare as text.
      if (!visit || visit.stamp <= last) return;
      if (visit.stamp > newest) newest = visit.stamp;
      const applicationId = byRouter.get(visit.router);
      if (!applicationId) return;
      for (const { step } of STEPS) {
        const at = Math.floor(visit.at / (step * 1000)) * step * 1000;
        const key = `${applicationId} ${step} ${at}`;
        const slot = slots.get(key) ?? { applicationId, step, at: new Date(at), ...noSums() };
        slots.set(key, slot);
        add(slot, visit);
      }
      const hour = Math.floor(visit.at / HOUR) * HOUR;
      for (const kind of ["path", "page", "source"] as const) {
        const name = visit[kind];
        if (name === null || !this.fits(applicationId, kind, hour, name)) continue;
        const key = `${applicationId} ${kind} ${hour} ${name}`;
        const count = counts.get(key) ?? {
          ...{ applicationId, kind, name, hour: new Date(hour) },
          ...noSums(),
        };
        counts.set(key, count);
        add(count, visit);
      }
    });
    if (newest === last) return;

    // Together with the position, so that nothing is counted twice or lost.
    await this.db.transaction(async (tx) => {
      for (const rows of chunks([...slots.values()])) {
        await tx
          .insert(trafficSlots)
          .values(rows)
          .onConflictDoUpdate({
            target: [trafficSlots.applicationId, trafficSlots.step, trafficSlots.at],
            set: more(trafficSlots),
          });
      }
      for (const rows of chunks([...counts.values()])) {
        await tx
          .insert(trafficCounts)
          .values(rows)
          .onConflictDoUpdate({
            target: [
              trafficCounts.applicationId,
              trafficCounts.kind,
              trafficCounts.hour,
              trafficCounts.name,
            ],
            set: more(trafficCounts),
          });
      }
      await tx
        .insert(settings)
        .values({ key: POSITION, value: newest })
        .onConflictDoUpdate({ target: settings.key, set: { value: newest } });
    });
  }

  private fits(applicationId: string, kind: CountKind, hour: number, name: string): boolean {
    if (hour > this.hour) {
      this.hour = hour;
      this.names = new Map();
    }
    const key = `${applicationId} ${kind}`;
    const names = this.names.get(key) ?? new Set();
    this.names.set(key, names);
    if (!names.has(name) && names.size >= MAX_NAMES) return false;
    names.add(name);
    return true;
  }

  async cleanup(now = new Date()): Promise<void> {
    await this.db
      .delete(trafficSlots)
      .where(
        or(
          ...STEPS.map(({ step, keepMs }) =>
            and(eq(trafficSlots.step, step), lt(trafficSlots.at, new Date(now.getTime() - keepMs))),
          ),
        ),
      );
    await this.db
      .delete(trafficCounts)
      .where(lt(trafficCounts.hour, new Date(now.getTime() - 25 * HOUR)));
  }
}

function* chunks<T>(rows: T[], size = 500): Generator<T[]> {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

/** Adds the new row to the one that is already there. */
const more = (table: typeof trafficSlots | typeof trafficCounts) => ({
  requests: sql`${table.requests} + excluded.requests`,
  errors: sql`${table.errors} + excluded.errors`,
  buckets: sql`(select array_agg(a + b order by i) from unnest(${table.buckets}, excluded.buckets) with ordinality as u(a, b, i))`,
});
