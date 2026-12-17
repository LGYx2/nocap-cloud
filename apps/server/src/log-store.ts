// Keeps what apps and databases write for 7 days. Docker throws a container's log away together
// with the container, so every deployment would start from nothing. Once a minute, and right
// before a container is removed, the new lines are copied to one file per service and day.
//
// Files, not Postgres: logs are written often, read rarely, and deleted a day at a time.
import { mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ServiceLogLine } from "@nocap/shared";
import { logLevel, type LogLevel } from "@nocap/shared/log-level";
import type { Config } from "./config";
import { inOrder, type Runtime } from "./runtime";

export interface LogSource {
  id: string;
  kind: "app" | "database";
}

export interface LogSearch {
  services: string[];
  since: Date;
  until?: Date;
  /** Only lines with this text, in any letter case. */
  text?: string;
  level?: LogLevel;
  limit: number;
}

const DAY = 86_400_000;
const KEEP_DAYS = 7;
/** Most lines copied from one container in one round. */
const ROUND_LINES = 20_000;
/** A service that writes more than this in a day keeps only the first part of that day. */
const DAY_BYTES = 20 * 1024 * 1024;
/** Most text one search reads, so a rare word in a week of logs cannot block the panel. */
const SEARCH_BYTES = 200 * 1024 * 1024;

/** "2026-01-31T10:00:00.123456789Z GET / 200": the time Docker adds, then the line. */
const LINE = /^(\d{4}-\d\d-\d\d)(T[\d:.]+Z) ?(.*)$/;
const SERVICE_ID = /^[0-9a-f-]{36}$/i;

/** Runs a job for every item, a few at a time. */
export async function pool<T>(items: T[], size: number, job: (item: T) => Promise<void>) {
  const queue = [...items];
  const worker = async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) await job(next);
  };
  await Promise.all(Array.from({ length: size }, worker));
}

export class LogStore {
  private readonly dir: string;
  /** The time of the last line copied, per container. */
  private readonly last = new Map<string, string>();
  /** Services copied since the panel started. */
  private readonly known = new Set<string>();
  /** One copy of a service at a time, so no line is written twice. */
  private readonly running = new Map<string, Promise<void>>();
  private readonly maxDayBytes: number;

  constructor(
    private readonly runtime: Runtime,
    config: Pick<Config, "DATA_DIR">,
    options: { maxDayBytes?: number } = {},
  ) {
    this.dir = join(resolve(config.DATA_DIR), "service-logs");
    this.maxDayBytes = options.maxDayBytes ?? DAY_BYTES;
  }

  private folder(service: string) {
    if (!SERVICE_ID.test(service)) throw new Error("Not a service id");
    return join(this.dir, service);
  }

  /** Days with a log, oldest first. */
  private async days(service: string): Promise<string[]> {
    const files = await readdir(this.folder(service)).catch(() => []);
    return files
      .filter((file) => /^\d{4}-\d\d-\d\d\.log$/.test(file))
      .map((file) => file.slice(0, 10))
      .sort();
  }

  /** Copies new lines of these services. Returns the ones Docker could not give. */
  async collect(sources: LogSource[]): Promise<string[]> {
    const unread: string[] = [];
    // Every log is a Docker command. A few at a time keeps a small server responsive.
    await pool(sources, 4, async (source) => {
      const before = this.running.get(source.id) ?? Promise.resolve();
      const copy = before.then(() => this.copy(source));
      const settled = copy.catch(() => undefined);
      this.running.set(source.id, settled);
      await copy.catch(() => unread.push(source.id));
      if (this.running.get(source.id) === settled) this.running.delete(source.id);
    });
    return unread;
  }

  private async copy({ id, kind }: LogSource): Promise<void> {
    const found =
      kind === "app"
        ? await this.runtime.containers(id)
        : [await this.runtime.databaseContainer(id)];
    const fresh: string[] = [];
    // After a restart of the panel, carry on after the last line in the files.
    const resume = this.known.has(id) ? undefined : await this.lastSaved(id);
    for (const container of found) {
      if (!container) continue;
      const since = this.last.get(container.id) ?? resume;
      const text = await this.runtime.logs(container.id, ROUND_LINES, since);
      for (const line of text.split("\n")) {
        const [, day, time, rest] = LINE.exec(line) ?? [];
        if (!day || !time || !rest?.trim()) continue;
        const at = day + time;
        // Docker includes the moment itself, which is already saved.
        if (since && at <= since) continue;
        fresh.push(line);
        this.last.set(container.id, at);
      }
    }
    this.known.add(id);
    if (fresh.length > 0) await this.save(id, fresh);
  }

  private async lastSaved(id: string): Promise<string | undefined> {
    const day = (await this.days(id)).at(-1);
    if (!day) return undefined;
    const text = await readFile(join(this.folder(id), `${day}.log`), "utf8");
    // Lines of two containers can be slightly out of order, so look at more than the last one.
    const times = text
      .slice(-20_000)
      .split("\n")
      .map((line) => line.split(" ", 1)[0] ?? "")
      .filter((time) => /^\d{4}-.*Z$/.test(time));
    return times.sort().at(-1);
  }

  private async save(id: string, lines: string[]): Promise<void> {
    const days = new Map<string, string[]>();
    for (const line of lines) {
      const day = line.slice(0, 10);
      days.set(day, [...(days.get(day) ?? []), line]);
    }
    const folder = this.folder(id);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    for (const [day, own] of days) {
      // Logs can hold private data: only the panel reads them. The size is read from the open
      // file, so it is the file being written to and not one swapped in after the check.
      const file = await open(join(folder, `${day}.log`), "a", 0o600);
      try {
        const { size } = await file.stat();
        if (size >= this.maxDayBytes) continue;
        await file.appendFile(`${inOrder(own).join("\n")}\n`);
      } finally {
        await file.close();
      }
    }
  }

  /** The newest matching lines, oldest first. `cut` says that there may be more. */
  async search(search: LogSearch): Promise<{ lines: ServiceLogLine[]; cut: boolean }> {
    const needle = search.text?.trim().toLowerCase() ?? "";
    const since = search.since.toISOString();
    const until = search.until?.toISOString();
    const lines: ServiceLogLine[] = [];
    let budget = SEARCH_BYTES;
    let cut = false;

    for (const service of search.services) {
      let left = search.limit;
      for (const day of (await this.days(service)).reverse()) {
        if (day < since.slice(0, 10) || left <= 0) break;
        if (until && day > until.slice(0, 10)) continue;
        if (budget <= 0) {
          cut = true;
          break;
        }
        const text = await readFile(join(this.folder(service), `${day}.log`), "utf8").catch(
          () => "",
        );
        budget -= text.length;
        // From the end: the newest lines matter most, and most searches stop early.
        for (let end = text.length - 1; end > 0 && left > 0;) {
          const start = text.lastIndexOf("\n", end - 1) + 1;
          const space = text.indexOf(" ", start);
          const at = text.slice(start, space);
          const line = text.slice(space + 1, end);
          end = start - 1;
          if (at < since || (until && at > until)) continue;
          if (needle && !line.toLowerCase().includes(needle)) continue;
          if (search.level && logLevel(line) !== search.level) continue;
          lines.push({ at, service, text: line });
          left -= 1;
        }
      }
      if (left <= 0) cut = true;
    }

    lines.reverse();
    lines.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    if (lines.length > search.limit) cut = true;
    return { lines: lines.slice(-search.limit), cut };
  }

  /** Deletes days older than a week, and the logs of services that no longer exist. */
  async cleanup(services: string[], now = new Date()): Promise<void> {
    const oldest = new Date(now.getTime() - KEEP_DAYS * DAY).toISOString().slice(0, 10);
    const keep = new Set(services);
    for (const service of await readdir(this.dir).catch(() => [])) {
      if (!SERVICE_ID.test(service)) continue;
      if (!keep.has(service)) {
        await this.forget(service);
        continue;
      }
      for (const day of await this.days(service)) {
        if (day < oldest) await rm(join(this.folder(service), `${day}.log`), { force: true });
      }
    }
  }

  async forget(service: string): Promise<void> {
    this.known.delete(service);
    await rm(this.folder(service), { recursive: true, force: true });
  }
}
