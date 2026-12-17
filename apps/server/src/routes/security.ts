// The Security and Activity pages: second factors, sessions, allowed addresses and the log.
import { and, desc, eq, getTableColumns, gt, lt } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { auditLogs, passkeys as passkeyTable, sessions, users } from "@nocap/db";
import {
  accessSettingsSchema,
  passkeyAddSchema,
  passwordChangeSchema,
  totpEnableSchema,
  type AccessSettings,
  type ActivityPage,
  type SecurityOverview,
  type TotpSetup,
} from "@nocap/shared";
import type { AppContext } from "../app";
import { audit, checkAudit } from "../audit";
import { addressList, contains, plainIp } from "../auth/access";
import {
  dropUnusedRecoveryCodes,
  factorsOf,
  needsSecondFactor,
  newRecoveryCodes,
  spendStep,
} from "../auth/factors";
import { passkeysAvailable } from "../auth/passkeys";
import { hashPassword } from "../auth/password";
import { deleteOtherSessions, deviceName } from "../auth/sessions";
import { matchTotp, newTotpSecret, totpUri } from "../auth/totp";
import { secretBox } from "../crypto";
import { confirmGuards, HttpError, parseBody, requireAuth } from "../http";
import { UUID } from "../views";

const PAGE = 50;

export async function securityRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db, config, passkeys, access } = ctx;
  const { once } = confirmGuards(db);

  const record = (request: FastifyRequest, action: string, metadata?: Record<string, unknown>) =>
    audit(db, { action, userId: request.user?.id, metadata, ip: request.ip }, request.log);

  /** Recovery codes for someone who just added their first second factor, or null. */
  async function firstRecoveryCodes(request: FastifyRequest): Promise<string[] | null> {
    const user = request.user!;
    const factors = await factorsOf(db, request, user.id);
    return factors.recoveryLeft === 0 ? newRecoveryCodes(db, user.id) : null;
  }

  app.get(
    "/api/security",
    { preHandler: requireAuth },
    async (request): Promise<SecurityOverview> => {
      const user = request.user!;
      const [factors, keys, open] = await Promise.all([
        factorsOf(db, request, user.id),
        db
          .select()
          .from(passkeyTable)
          .where(eq(passkeyTable.userId, user.id))
          .orderBy(passkeyTable.createdAt),
        db
          .select()
          .from(sessions)
          .where(
            and(
              eq(sessions.userId, user.id),
              gt(sessions.expiresAt, new Date()),
              gt(
                sessions.lastSeenAt,
                new Date(Date.now() - config.SESSION_IDLE_DAYS * 24 * 60 * 60_000),
              ),
            ),
          )
          .orderBy(desc(sessions.lastSeenAt)),
      ]);
      return {
        totpEnabled: factors.totp,
        recoveryCodesLeft: factors.recoveryLeft,
        passkeysAvailable: passkeysAvailable(request),
        passkeys: keys.map((key) => ({
          id: key.id,
          name: key.name,
          rpId: key.rpId,
          lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
          createdAt: key.createdAt.toISOString(),
        })),
        sessions: open.map((row) => ({
          id: row.publicId,
          current: row.id === request.session?.id,
          ip: row.ip,
          device: deviceName(row.userAgent),
          lastSeenAt: row.lastSeenAt.toISOString(),
          createdAt: row.createdAt.toISOString(),
        })),
      };
    },
  );

  app.put("/api/security/password", { preHandler: requireAuth }, async (request, reply) => {
    const input = parseBody(passwordChangeSchema, request, reply);
    if (!input) return;
    await once(request);
    const passwordHash = await hashPassword(input.password);
    await db.update(users).set({ passwordHash }).where(eq(users.id, request.user!.id));
    const signedOut = await deleteOtherSessions(db, request.user!.id, request.session!.id);
    await record(request, "security.password_changed", { signedOut });
    return { signedOut };
  });

  // ---------------------------------------------------------------- codes from an app

  app.post(
    "/api/security/totp",
    { preHandler: [requireAuth, once] },
    async (request): Promise<TotpSetup> => {
      const user = request.user!;
      const factors = await factorsOf(db, request, user.id);
      if (factors.totp) throw new HttpError(409, "Codes from an app are already on.");
      const secret = newTotpSecret();
      await db
        .update(users)
        .set({ totpSecretEnc: secretBox(config.NOCAP_SECRET).seal(secret), totpLastStep: null })
        .where(eq(users.id, user.id));
      return { secret, uri: totpUri(secret, user.email) };
    },
  );

  /** The first code proves that the app has the secret, so nobody locks themselves out. */
  app.post(
    "/api/security/totp/enable",
    { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const input = parseBody(totpEnableSchema, request, reply);
      if (!input) return;
      const user = request.user!;
      const [row] = await db.select().from(users).where(eq(users.id, user.id));
      if (!row?.totpSecretEnc || row.totpEnabledAt) {
        throw new HttpError(409, "Start the setup again.");
      }
      const secret = secretBox(config.NOCAP_SECRET).open(row.totpSecretEnc);
      const step = matchTotp(secret, input.code.replace(/\s/g, ""));
      if (step === null || !(await spendStep(db, user.id, step))) {
        return reply.code(400).send({
          error: "Check the highlighted fields",
          fields: { code: "Wrong code. Check that the clock on your phone is right." },
        });
      }
      await db.update(users).set({ totpEnabledAt: new Date() }).where(eq(users.id, user.id));
      const recoveryCodes = await firstRecoveryCodes(request);
      await record(request, "security.totp_enabled");
      return { recoveryCodes };
    },
  );

  app.delete("/api/security/totp", { preHandler: [requireAuth, once] }, async (request, reply) => {
    const user = request.user!;
    await db
      .update(users)
      .set({ totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null })
      .where(eq(users.id, user.id));
    await dropUnusedRecoveryCodes(db, await factorsOf(db, request, user.id), user.id);
    await record(request, "security.totp_disabled");
    return reply.code(204).send();
  });

  // ---------------------------------------------------------------- passkeys

  // Asking for the options spends the confirmation; the answer is tied to the same session.
  app.post("/api/security/passkeys/options", { preHandler: [requireAuth, once] }, async (request) =>
    passkeys.addOptions(request, request.user!, request.session!.id),
  );

  app.post("/api/security/passkeys", { preHandler: requireAuth }, async (request, reply) => {
    const input = parseBody(passkeyAddSchema, request, reply);
    if (!input) return;
    await passkeys.add(request, request.user!, request.session!.id, input);
    const recoveryCodes = await firstRecoveryCodes(request);
    await record(request, "security.passkey_added", { name: input.name });
    return reply.code(201).send({ recoveryCodes });
  });

  app.delete<{ Params: { id: string } }>(
    "/api/security/passkeys/:id",
    { preHandler: [requireAuth, once] },
    async (request, reply) => {
      const user = request.user!;
      const [removed] = await db
        .delete(passkeyTable)
        .where(and(eq(passkeyTable.id, request.params.id), eq(passkeyTable.userId, user.id)))
        .returning({ name: passkeyTable.name });
      if (!removed) throw new HttpError(404, "Passkey not found");
      await dropUnusedRecoveryCodes(db, await factorsOf(db, request, user.id), user.id);
      await record(request, "security.passkey_removed", { name: removed.name });
      return reply.code(204).send();
    },
  );

  app.post("/api/security/recovery-codes", { preHandler: [requireAuth, once] }, async (request) => {
    const user = request.user!;
    if (!needsSecondFactor(await factorsOf(db, request, user.id))) {
      throw new HttpError(409, "Add a passkey or codes from an app first.");
    }
    const recoveryCodes = await newRecoveryCodes(db, user.id);
    await record(request, "security.recovery_codes_created");
    return { recoveryCodes };
  });

  // ---------------------------------------------------------------- sessions

  // No confirmation here: signing a stranger out must be quick.
  app.delete<{ Params: { id: string } }>(
    "/api/security/sessions/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      if (!UUID.test(request.params.id)) throw new HttpError(404, "Session not found");
      const rows = await db
        .delete(sessions)
        .where(and(eq(sessions.publicId, request.params.id), eq(sessions.userId, request.user!.id)))
        .returning({ id: sessions.id });
      if (rows.length === 0) throw new HttpError(404, "Session not found");
      await record(request, "security.session_ended");
      return reply.code(204).send();
    },
  );

  app.delete("/api/security/sessions", { preHandler: requireAuth }, async (request) => {
    const signedOut = await deleteOtherSessions(db, request.user!.id, request.session!.id);
    await record(request, "security.sessions_ended", { signedOut });
    return { signedOut };
  });

  // ---------------------------------------------------------------- allowed addresses

  app.get("/api/security/access", { preHandler: requireAuth }, async (request) => ({
    access: {
      allowed: await access.allowed(),
      current: plainIp(request.ip),
    } satisfies AccessSettings,
  }));

  app.put("/api/security/access", { preHandler: requireAuth }, async (request, reply) => {
    const input = parseBody(accessSettingsSchema, request, reply);
    if (!input) return;
    const allowed = [...new Set(input.allowed)];
    if (allowed.length > 0 && !contains(addressList(allowed), request.ip)) {
      throw new HttpError(
        400,
        `Add your own address (${plainIp(request.ip)}) too, or this would lock you out.`,
      );
    }
    await once(request);
    await access.save(allowed);
    await record(request, "security.access_changed", { allowed });
    return { access: { allowed, current: plainIp(request.ip) } satisfies AccessSettings };
  });

  // ---------------------------------------------------------------- activity

  app.get<{ Querystring: { before?: string } }>(
    "/api/activity",
    { preHandler: requireAuth },
    async (request): Promise<ActivityPage> => {
      const before = Number(request.query.before);
      const columns = getTableColumns(auditLogs);
      const rows = await db
        .select({ ...columns, user: users.name })
        .from(auditLogs)
        .leftJoin(users, eq(users.id, auditLogs.userId))
        .where(Number.isSafeInteger(before) && before > 0 ? lt(auditLogs.seq, before) : undefined)
        .orderBy(desc(auditLogs.seq))
        .limit(PAGE);
      return {
        entries: rows.map((row) => ({
          id: row.id,
          seq: row.seq,
          action: row.action,
          user: row.user,
          targetType: row.targetType,
          targetId: row.targetId,
          metadata: (row.metadata as Record<string, unknown> | null) ?? null,
          ip: row.ip,
          createdAt: row.createdAt.toISOString(),
        })),
        next: rows.length === PAGE ? (rows.at(-1)?.seq ?? null) : null,
      };
    },
  );

  app.get(
    "/api/activity/check",
    { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async () => checkAudit(db),
  );
}
