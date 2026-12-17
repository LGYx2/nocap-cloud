import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  addressChecks,
  applications,
  auditLogs,
  deployments,
  incidents,
  metrics,
  uptimeChecks,
} from "@nocap/db";
import { incidentNoteSchema, type IncidentEvent, type IncidentReport } from "@nocap/shared";
import type { AppContext } from "../app";
import { HttpError, parseBody, requireAuth } from "../http";
import { UUID } from "../views";
import { toIncident } from "./monitoring";

type IdParams = { Params: { id: string } };

const MINUTE = 60_000;
/** Checks and readings are a minute apart, so this is enough to see what led to it. */
const BEFORE = 5 * MINUTE;
const AFTER = 2 * MINUTE;
/** A deployment this close before an incident is worth a look. */
const DEPLOY_BEFORE = 30 * MINUTE;
const LOG_LINES = 300;

const megabytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

const ACTIONS: Record<string, string> = {
  "application.start": "started",
  "application.stop": "stopped",
  "application.restart": "restarted",
};

export async function incidentRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db, logs } = ctx;

  async function find(id: string) {
    const [row] = UUID.test(id)
      ? await db.select().from(incidents).where(eq(incidents.id, id))
      : [];
    if (!row) throw new HttpError(404, "Incident not found");
    return row;
  }

  app.get<IdParams>(
    "/api/monitoring/incidents/:id",
    { preHandler: requireAuth },
    async (request): Promise<IncidentReport> => {
      const row = await find(request.params.id);
      const target = row.targetId ?? "";
      const start = row.startedAt.getTime();
      const end = (row.resolvedAt ?? new Date()).getTime();
      const from = new Date(start - BEFORE);
      const to = new Date(end + AFTER);

      const [found] = target
        ? await db
            .select({
              id: applications.id,
              name: applications.name,
              projectId: applications.projectId,
              memoryMb: applications.memoryMb,
              port: applications.port,
            })
            .from(applications)
            .where(eq(applications.id, target))
        : [];
      const [address] =
        row.kind === "address_down" && target
          ? await db.select().from(addressChecks).where(eq(addressChecks.id, target))
          : [];
      const events: IncidentEvent[] = [];
      const add = (at: Date, tone: IncidentEvent["tone"], title: string, detail: string | null) =>
        events.push({ at: at.toISOString(), tone, title, detail });

      let missed: number | null = null;
      let deployment: IncidentReport["deployment"] = null;
      let memoryFull = false;

      if (found) {
        const [checks, releases, people, memory] = await Promise.all([
          db
            .select()
            .from(uptimeChecks)
            .where(
              and(
                eq(uptimeChecks.applicationId, target),
                gte(uptimeChecks.at, from),
                lte(uptimeChecks.at, to),
              ),
            )
            .orderBy(asc(uptimeChecks.at)),
          db
            .select()
            .from(deployments)
            .where(
              and(
                eq(deployments.applicationId, target),
                gte(deployments.finishedAt, new Date(start - DEPLOY_BEFORE)),
                lte(deployments.finishedAt, to),
              ),
            )
            .orderBy(asc(deployments.finishedAt)),
          db
            .select()
            .from(auditLogs)
            .where(
              and(
                eq(auditLogs.targetId, target),
                inArray(auditLogs.action, Object.keys(ACTIONS)),
                gte(auditLogs.createdAt, from),
                lte(auditLogs.createdAt, to),
              ),
            )
            .orderBy(asc(auditLogs.createdAt)),
          db
            .select()
            .from(metrics)
            .where(
              and(
                eq(metrics.target, target),
                gte(metrics.at, from),
                lte(metrics.at, row.startedAt),
              ),
            )
            .orderBy(desc(metrics.memory))
            .limit(1),
        ]);

        const limit = (found.memoryMb ?? 0) * 1024 * 1024;
        const [peak] = memory;
        if (peak && limit && peak.memory >= limit * 0.9) {
          memoryFull = true;
          add(
            peak.at,
            "warn",
            `${found.name} used almost all of its memory`,
            `${megabytes(peak.memory)} of ${found.memoryMb} MB`,
          );
        }

        if (row.kind !== "deploy_failed") {
          for (const release of releases) {
            const at = release.finishedAt ?? release.createdAt;
            const live = release.status !== "failed";
            if (live && at.getTime() <= start) {
              deployment = { id: release.id, at: at.toISOString() };
            }
            add(
              at,
              live ? "plain" : "bad",
              live ? "A new version went live" : "A deployment failed",
              release.commitMessage?.split("\n")[0] ?? null,
            );
          }
        }
        for (const entry of people) {
          add(
            entry.createdAt,
            "plain",
            `${found.name} was ${ACTIONS[entry.action]}`,
            "By hand, in the panel",
          );
        }

        if (row.kind === "app_down") {
          const inside = checks.filter((c) => !c.ok && c.at.getTime() <= end);
          missed = inside.length;
          const first = inside[0];
          if (first && first.at.getTime() < start) {
            add(
              first.at,
              "bad",
              first.status ? `It answered with HTTP ${first.status}` : "No answer",
              `The first miss, on port ${found.port ?? 3000}`,
            );
          }
        }
      }

      const instant =
        row.resolvedAt?.getTime() === start &&
        (row.kind === "deploy_failed" || row.kind === "log_line");
      if (instant) {
        add(row.startedAt, "bad", row.title, row.detail);
      } else {
        const twice = row.kind === "app_down" || row.kind === "address_down";
        add(row.startedAt, "bad", "Incident opened", twice ? "Second miss in a row" : row.detail);
        if (row.resolvedAt) {
          add(
            row.resolvedAt,
            "good",
            twice ? "It answered again" : "Back to normal",
            "Incident closed",
          );
        }
      }
      // Newest last, and at the same moment in the order they were added.
      events.sort((a, b) => a.at.localeCompare(b.at));

      const source = found ? [{ id: found.id, kind: "app" as const }] : [];
      if (source.length && !row.resolvedAt) await logs.collect(source);
      const { lines, cut } = await logs.search({
        services: source.map((s) => s.id),
        since: from,
        until: to,
        limit: LOG_LINES,
      });

      return {
        incident: toIncident(row, found?.projectId ?? address?.projectId ?? null),
        note: row.note,
        app: found ? { id: found.id, name: found.name, memoryMb: found.memoryMb } : null,
        missed,
        deployment,
        memoryFull,
        events,
        lines,
        cut,
      };
    },
  );

  app.put<IdParams>(
    "/api/monitoring/incidents/:id/note",
    { preHandler: requireAuth },
    async (request, reply) => {
      const input = parseBody(incidentNoteSchema, request, reply);
      if (!input) return;
      const row = await find(request.params.id);
      await db
        .update(incidents)
        .set({ note: input.note || sql`null` })
        .where(eq(incidents.id, row.id));
      return { note: input.note || null };
    },
  );
}
