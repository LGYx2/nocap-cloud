import { and, eq, gte } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { addressChecks, domains, projects, uptimeDays } from "@nocap/db";
import {
  addressCheckSchema,
  UPTIME_DAYS,
  type CertificateStatus,
  type UptimeOverview,
  type UptimeTarget,
} from "@nocap/shared";
import type { AppContext } from "../app";
import { audit } from "../audit";
import { HttpError, parseBody, requireAuth } from "../http";
import { pool } from "../log-store";
import { dayOf } from "../monitor";
import { loadApplications, UUID } from "../views";

const DAY = 86_400_000;

export async function uptimeRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db, certificates } = ctx;

  app.get<{ Querystring: { project?: string } }>(
    "/api/monitoring/uptime",
    { preHandler: requireAuth },
    async (request): Promise<UptimeOverview> => {
      const { project } = request.query;
      const days = Array.from({ length: UPTIME_DAYS }, (_, i) =>
        dayOf(new Date(Date.now() - (UPTIME_DAYS - 1 - i) * DAY)),
      );
      const [apps, addresses, rows] = await Promise.all([
        loadApplications(db, {}),
        db.select().from(addressChecks).orderBy(addressChecks.createdAt),
        db
          .select()
          .from(uptimeDays)
          .where(gte(uptimeDays.day, days[0] ?? "")),
      ]);

      const history = (target: string): UptimeTarget => {
        const own = new Map(rows.filter((r) => r.target === target).map((r) => [r.day, r]));
        const sum = (key: "total" | "failed" | "msSum") =>
          [...own.values()].reduce((all, row) => all + row[key], 0);
        const answered = sum("total") - sum("failed");
        return {
          days: days.map((day) => {
            const row = own.get(day);
            return { day, up: row ? (row.total - row.failed) / row.total : null };
          }),
          // Two decimals, rounded down: 100% means that nothing was missed.
          uptime: sum("total") ? Math.floor((answered / sum("total")) * 10_000) / 100 : null,
          responseMs: answered ? Math.round(sum("msSum") / answered) : null,
        };
      };
      const inProject = (row: { projectId: string | null }) =>
        !project || row.projectId === project;

      return {
        apps: apps.filter(inProject).map((a) => ({
          id: a.id,
          name: a.name,
          projectId: a.projectId,
          projectName: a.projectName,
          stack: a.stack,
          status: a.status,
          healthPath: a.healthPath,
          ...history(a.id),
        })),
        addresses: addresses.filter(inProject).map((c) => ({
          id: c.id,
          url: c.url,
          everyMinutes: c.everyMinutes,
          projectId: c.projectId,
          ...history(c.id),
        })),
      };
    },
  );

  app.post(
    "/api/monitoring/addresses",
    { preHandler: requireAuth, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const input = parseBody(addressCheckSchema, request, reply);
      if (!input) return;
      const projectId = input.projectId ?? null;
      if (projectId) {
        const [row] = await db.select().from(projects).where(eq(projects.id, projectId));
        if (!row) throw new HttpError(404, "Project not found");
      }
      if ((await db.$count(addressChecks)) >= 50) {
        throw new HttpError(409, "Up to 50 addresses. Remove one first.");
      }
      const [created] = await db
        .insert(addressChecks)
        .values({ url: input.url, everyMinutes: input.everyMinutes, projectId })
        .returning();
      await audit(db, {
        action: "address_check.created",
        userId: request.user?.id,
        targetId: created?.id,
        metadata: { name: input.url },
        ip: request.ip,
      });
      return reply.code(201).send({ id: created?.id });
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/monitoring/addresses/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      const { id } = request.params;
      if (!UUID.test(id)) throw new HttpError(404, "Address not found");
      const [gone] = await db.delete(addressChecks).where(eq(addressChecks.id, id)).returning();
      if (!gone) throw new HttpError(404, "Address not found");
      await db.delete(uptimeDays).where(eq(uptimeDays.target, id));
      await audit(db, {
        action: "address_check.deleted",
        userId: request.user?.id,
        targetId: id,
        metadata: { name: gone.url },
        ip: request.ip,
      });
      return reply.code(204).send();
    },
  );

  // On its own, because it connects to every domain and can take a few seconds.
  app.get<{ Querystring: { project?: string } }>(
    "/api/monitoring/certificates",
    { preHandler: requireAuth },
    async (request): Promise<{ certificates: CertificateStatus[] }> => {
      const apps = new Map((await loadApplications(db, {})).map((a) => [a.id, a]));
      const hosts = (
        await db
          .select()
          .from(domains)
          .where(and(eq(domains.https, true)))
          .orderBy(domains.createdAt)
      ).filter((d) => {
        const owner = apps.get(d.applicationId)?.projectId;
        return !request.query.project || owner === request.query.project;
      });
      const found = new Map<string, CertificateStatus>();
      await pool(hosts, 6, async ({ hostname, applicationId }) => {
        const { validTo, error } = await certificates.get(hostname);
        found.set(hostname, {
          hostname,
          applicationId,
          daysLeft: validTo ? Math.floor((validTo.getTime() - Date.now()) / DAY) : null,
          error,
        });
      });
      return { certificates: hosts.flatMap((h) => found.get(h.hostname) ?? []) };
    },
  );
}
