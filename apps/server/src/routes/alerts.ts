import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { alertChannels, alertRules, applications, projects } from "@nocap/db";
import {
  alertChannelSchema,
  alertRuleSchema,
  quietHoursSchema,
  type AlertChannel,
  type AlertRule,
  type AlertRuleInput,
  type AlertSettings,
} from "@nocap/shared";
import type { z } from "zod";
import type { AppContext } from "../app";
import { audit } from "../audit";
import { confirmGuards, HttpError, parseBody, requireAuth } from "../http";
import { UUID } from "../views";

type IdParams = { Params: { id: string } };

const toChannel = (row: typeof alertChannels.$inferSelect): AlertChannel => ({
  id: row.id,
  type: row.type,
  hint: row.hint,
});

const toRule = (row: typeof alertRules.$inferSelect): AlertRule => ({
  id: row.id,
  kind: row.kind,
  projectId: row.projectId,
  applicationId: row.applicationId,
  threshold: row.threshold,
  minutes: row.minutes,
  text: row.text,
  enabled: row.enabled,
  channels: row.channels,
});

export async function alertRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db } = ctx;
  const { alerts } = ctx.monitor;
  const { once } = confirmGuards(db);

  const record = (request: FastifyRequest, action: string, targetId?: string, name?: string) =>
    audit(db, {
      action,
      userId: request.user?.id,
      targetId,
      metadata: name ? { name } : undefined,
      ip: request.ip,
    });

  async function load(): Promise<AlertSettings> {
    const [rules, channels, quiet] = await Promise.all([
      alerts.rules(),
      alerts.channels(),
      alerts.quietHours(),
    ]);
    return { rules: rules.map(toRule), channels: channels.map(toChannel), quiet };
  }

  app.get("/api/monitoring/alerts", { preHandler: requireAuth }, load);

  // ---------------------------------------------------------------- rules

  /** The columns of a rule. What its kind does not use is cleared. */
  async function values(input: z.output<typeof alertRuleSchema>) {
    const server = input.kind === "server_disk" || input.kind === "server_memory";
    const applicationId = server ? null : (input.applicationId ?? null);
    let projectId = server ? null : (input.projectId ?? null);
    if (applicationId) {
      const [row] = await db
        .select({ projectId: applications.projectId })
        .from(applications)
        .where(eq(applications.id, applicationId));
      if (!row) throw new HttpError(404, "Application not found");
      projectId = row.projectId;
    } else if (projectId) {
      const [row] = await db.select().from(projects).where(eq(projects.id, projectId));
      if (!row) throw new HttpError(404, "Project not found");
    }
    return {
      kind: input.kind,
      projectId,
      applicationId,
      threshold: "threshold" in input ? input.threshold : null,
      minutes: "minutes" in input ? input.minutes : null,
      text: "text" in input ? input.text : null,
      channels: input.channels ?? null,
      enabled: input.enabled,
    } satisfies Omit<AlertRule, "id"> & { kind: AlertRuleInput["kind"] };
  }

  app.post("/api/monitoring/rules", { preHandler: requireAuth }, async (request, reply) => {
    const input = parseBody(alertRuleSchema, request, reply);
    if (!input) return;
    if ((await db.$count(alertRules)) >= 100) {
      throw new HttpError(409, "Up to 100 rules. Remove one first.");
    }
    const [row] = await db
      .insert(alertRules)
      .values(await values(input))
      .returning();
    if (!row) throw new Error("Rule was not created");
    await record(request, "alert_rule.created", row.id, row.kind);
    return reply.code(201).send({ rule: toRule(row) });
  });

  app.put<IdParams>(
    "/api/monitoring/rules/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      const input = parseBody(alertRuleSchema, request, reply);
      if (!input) return;
      if (!UUID.test(request.params.id)) throw new HttpError(404, "Rule not found");
      const [row] = await db
        .update(alertRules)
        .set(await values(input))
        .where(eq(alertRules.id, request.params.id))
        .returning();
      if (!row) throw new HttpError(404, "Rule not found");
      await record(request, "alert_rule.updated", row.id, row.kind);
      return { rule: toRule(row) };
    },
  );

  app.delete<IdParams>(
    "/api/monitoring/rules/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      if (!UUID.test(request.params.id)) throw new HttpError(404, "Rule not found");
      const [row] = await db
        .delete(alertRules)
        .where(eq(alertRules.id, request.params.id))
        .returning();
      if (!row) throw new HttpError(404, "Rule not found");
      await record(request, "alert_rule.deleted", row.id, row.kind);
      return reply.code(204).send();
    },
  );

  // ---------------------------------------------------------------- channels

  // Alerts report strange sign-ins, so a stranger must not be able to add or remove a channel.
  app.post("/api/monitoring/channels", { preHandler: requireAuth }, async (request, reply) => {
    const input = parseBody(alertChannelSchema, request, reply);
    if (!input) return;
    if ((await db.$count(alertChannels)) >= 20) {
      throw new HttpError(409, "Up to 20 places. Remove one first.");
    }
    await once(request);
    const row = await alerts.addChannel(input);
    await record(request, "alert_channel.created", row.id, row.hint);
    return reply.code(201).send({ channel: toChannel(row) });
  });

  app.delete<IdParams>(
    "/api/monitoring/channels/:id",
    { preHandler: [requireAuth, once] },
    async (request, reply) => {
      if (!UUID.test(request.params.id)) throw new HttpError(404, "Channel not found");
      const [row] = await db
        .delete(alertChannels)
        .where(eq(alertChannels.id, request.params.id))
        .returning();
      if (!row) throw new HttpError(404, "Channel not found");
      // Rules that only used this channel would go silent without anyone noticing.
      for (const rule of await alerts.rules()) {
        if (!rule.channels?.includes(row.id)) continue;
        const left = rule.channels.filter((id) => id !== row.id);
        await db
          .update(alertRules)
          .set({ channels: left.length > 0 ? left : null })
          .where(eq(alertRules.id, rule.id));
      }
      await record(request, "alert_channel.deleted", row.id, row.hint);
      return reply.code(204).send();
    },
  );

  app.post<IdParams>(
    "/api/monitoring/channels/:id/test",
    { preHandler: requireAuth, config: { rateLimit: { max: 5, timeWindow: "1 minute" } } },
    async (request) => {
      const row = (await alerts.channels()).find((c) => c.id === request.params.id);
      if (!row) throw new HttpError(404, "Channel not found");
      const sent = await alerts.deliver(row, {
        text: "This is a test alert. Alerts are set up correctly.",
        event: "test",
        state: "event",
      });
      if (!sent) throw new HttpError(409, "The message did not arrive. Check the address.");
      return { sent };
    },
  );

  app.put("/api/monitoring/quiet", { preHandler: requireAuth }, async (request, reply) => {
    const input = parseBody(quietHoursSchema, request, reply);
    if (!input) return;
    await alerts.setQuietHours(input);
    await record(request, "alert_quiet.updated");
    return { quiet: input };
  });
}
