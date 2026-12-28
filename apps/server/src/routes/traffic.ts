import { and, gte, inArray, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { trafficCounts, trafficSlots } from "@nocap/db";
import { MONITOR_RANGES, type MonitorRange, type TrafficReport } from "@nocap/shared";
import type { AppContext } from "../app";
import { HttpError, requireAuth } from "../http";
import { addSums, noSums, slowest, type Sums } from "../traffic";
import { loadApplications, UUID } from "../views";

const SLOTS: Record<MonitorRange, { step: number; count: number }> = {
  "1h": { step: 60, count: 60 },
  "24h": { step: 900, count: 96 },
  "7d": { step: 7200, count: 84 },
};
const ROWS = 20;

const share = ({ errors, requests }: Sums) => (requests ? (errors / requests) * 100 : 0);

export async function trafficRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db } = ctx;

  app.get<{ Querystring: { range?: string; project?: string; app?: string } }>(
    "/api/monitoring/traffic",
    { preHandler: requireAuth },
    async (request): Promise<TrafficReport> => {
      const { project, app: only } = request.query;
      if (only && !UUID.test(only)) throw new HttpError(404, "Application not found");
      const range = MONITOR_RANGES.find((r) => r === request.query.range) ?? "1h";
      const { step, count } = SLOTS[range];
      const apps = (await loadApplications(db, {})).filter(
        (a) => !project || a.projectId === project,
      );
      const ids = apps.map((a) => a.id).filter((id) => !only || id === only);
      const now = Date.now();
      // Ends with the last slot that is over: one that is still filling up looks like a drop.
      const end = Math.floor(now / (step * 1000)) * step * 1000;
      const times = Array.from({ length: count }, (_, i) => end - (count - i) * step * 1000);

      const [slots, counts] = ids.length
        ? await Promise.all([
            db
              .select()
              .from(trafficSlots)
              .where(
                and(
                  eq(trafficSlots.step, step),
                  gte(trafficSlots.at, new Date(times[0] ?? now)),
                  inArray(trafficSlots.applicationId, ids),
                ),
              ),
            db
              .select()
              .from(trafficCounts)
              .where(
                and(
                  gte(trafficCounts.hour, new Date(now - 86_400_000)),
                  inArray(trafficCounts.applicationId, ids),
                ),
              ),
          ])
        : [[], []];

      const byTime = new Map(times.map((t) => [t, noSums()]));
      const all = noSums();
      for (const row of slots) {
        const sums = byTime.get(row.at.getTime());
        if (!sums) continue;
        addSums(sums, row);
        addSums(all, row);
      }

      const group = (kind: "path" | "page" | "source") => {
        const rows = new Map<string, { name: string; appId: string } & Sums>();
        for (const row of counts) {
          if (row.kind !== kind) continue;
          // Pages and sites are the same thing in every app. An address belongs to its app.
          const key = kind === "path" ? `${row.applicationId} ${row.name}` : row.name;
          const sums = rows.get(key) ?? { name: row.name, appId: row.applicationId, ...noSums() };
          rows.set(key, sums);
          addSums(sums, row);
        }
        return [...rows.values()];
      };
      const most = (kind: "page" | "source") =>
        group(kind)
          .sort((a, b) => b.requests - a.requests)
          .slice(0, 5)
          .map(({ name, requests }) => ({ name, views: requests }));

      return {
        range,
        apps: apps.map(({ id, name, projectId }) => ({ id, name, projectId })),
        points: times.map((t) => {
          const sums = byTime.get(t) ?? noSums();
          return {
            t,
            requests: sums.requests / (step / 60),
            slowest: slowest(sums.buckets),
            errors: share(sums),
          };
        }),
        requests: all.requests / ((count * step) / 60),
        slowest: slowest(all.buckets),
        errors: share(all),
        addresses: group("path")
          .map((row) => ({
            path: row.name,
            app: apps.find((a) => a.id === row.appId)?.name ?? "",
            requests: row.requests,
            slowest: slowest(row.buckets),
            errors: share(row),
          }))
          .sort((a, b) => (b.slowest ?? 0) - (a.slowest ?? 0))
          .slice(0, ROWS),
        pages: most("page"),
        sources: most("source"),
      };
    },
  );
}
