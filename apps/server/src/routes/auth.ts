import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { settings, users } from "@nocap/db";
import {
  confirmSchema,
  loginCodeSchema,
  loginSchema,
  passkeyLoginSchema,
  setupSchema,
  type ConfirmMethods,
  type LoginResponse,
  type PublicUser,
  type SetupStatus,
} from "@nocap/shared";
import { audit } from "../audit";
import {
  acceptCode,
  factorsOf,
  needsSecondFactor,
  secondFactorMethods,
  type Factors,
} from "../auth/factors";
import { fakeVerify, hashPassword, verifyPassword } from "../auth/password";
import { Pending } from "../auth/pending";
import {
  clearSessionCookie,
  createSession,
  deleteSession,
  deviceName,
  isKnownDevice,
  markConfirmed,
  rememberDevice,
  setSessionCookie,
} from "../auth/sessions";
import { Throttle } from "../auth/throttle";
import { safeEqual } from "../git";
import { HttpError, parseBody, requireAuth } from "../http";
import type { AppContext } from "../app";

const SETUP_KEY = "setup_completed";

/** Login and setup forms get 10 tries per minute per IP. */
const strictLimit = { rateLimit: { max: 10, timeWindow: "1 minute" } };
const MINUTE = 60_000;

interface Ticket {
  user: PublicUser;
  tries: number;
}

function assertNotLocked(throttle: Throttle, key: string): void {
  const wait = throttle.wait(key);
  if (wait === 0) return;
  const minutes = Math.ceil(wait / MINUTE);
  throw new HttpError(
    429,
    `Too many wrong tries. Wait ${minutes} ${minutes === 1 ? "minute" : "minutes"} and try again.`,
  );
}

export async function authRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db, config, passkeys, monitor } = ctx;

  const passwordTries = new Throttle(10, MINUTE, 60 * MINUTE);
  // Guessing codes means the password is already known, so the wait grows much longer.
  const codeTries = new Throttle(5, MINUTE, 24 * 60 * MINUTE);
  const confirmTries = new Throttle(5, MINUTE, 60 * MINUTE);
  const tickets = new Pending<Ticket>(5 * MINUTE);

  // A new panel belongs to whoever reaches it first, so setup asks for a code that only someone
  // with access to the server can read. Without one from install.sh, the log shows it.
  let setupCode = config.NOCAP_SETUP_CODE || null;
  const setupDone = async () =>
    (await db.select().from(settings).where(eq(settings.key, SETUP_KEY))).length > 0;
  if (!setupCode && config.NODE_ENV === "production" && !(await setupDone())) {
    setupCode = randomBytes(8).toString("hex");
    app.log.warn(`Setup code for the first sign-in: ${setupCode}`);
  }

  async function signIn(
    request: FastifyRequest,
    reply: FastifyReply,
    user: PublicUser,
    method: string,
  ): Promise<{ user: PublicUser }> {
    const userAgent = request.headers["user-agent"];
    const session = await createSession(db, user.id, {
      days: config.SESSION_DAYS,
      ip: request.ip,
      userAgent,
    });
    setSessionCookie(request, reply, session);
    const known = await isKnownDevice(db, request, user.id);
    if (!known) await rememberDevice(db, request, reply, user.id);
    const newDevice = !known && method !== "setup";
    const device = deviceName(userAgent);
    await audit(
      db,
      {
        action: "auth.login",
        userId: user.id,
        metadata: { method, device, newDevice },
        ip: request.ip,
      },
      request.log,
    );
    if (newDevice) {
      // Not awaited: a slow webhook must not hold up the sign-in.
      monitor.alerts
        .everywhere({
          text:
            `New sign-in to ${user.email} from ${device} (${request.ip}). ` +
            "If it was not you, change the password and sign out the other sessions.",
          event: "new_device",
          state: "event",
        })
        .catch((err: unknown) => request.log.error({ err }, "new device alert failed"));
    }
    return { user };
  }

  const failed = (request: FastifyRequest, userId: string | null, metadata: object) =>
    audit(
      db,
      { action: "auth.login_failed", userId, metadata: { ...metadata }, ip: request.ip },
      request.log,
    );

  app.get("/api/setup/status", async (): Promise<SetupStatus> => {
    const needsSetup = !(await setupDone());
    return { needsSetup, codeRequired: needsSetup && setupCode !== null };
  });

  app.post("/api/setup", { config: strictLimit }, async (request, reply) => {
    const input = parseBody(setupSchema, request, reply);
    if (!input) return;
    if (await setupDone()) throw new HttpError(409, "Setup is already done. Sign in instead.");
    if (setupCode && !safeEqual(setupCode, input.code ?? "")) {
      return reply.code(400).send({
        error: "Check the highlighted fields",
        fields: { code: "Wrong code. The installer printed it at the end." },
      });
    }

    const passwordHash = await hashPassword(input.password);

    // Claiming the setup_completed key is atomic, so two setups racing each other
    // cannot both create an admin.
    const user = await db.transaction(async (tx) => {
      const claimed = await tx
        .insert(settings)
        .values({ key: SETUP_KEY, value: { at: new Date().toISOString() } })
        .onConflictDoNothing()
        .returning({ key: settings.key });
      if (claimed.length === 0) {
        throw new HttpError(409, "Setup is already done. Sign in instead.");
      }
      const [created] = await tx
        .insert(users)
        .values({ email: input.email, name: input.name, passwordHash })
        .returning({ id: users.id, email: users.email, name: users.name });
      if (!created) throw new Error("Admin user was not created");
      return created;
    });

    await audit(db, { action: "setup.completed", userId: user.id, ip: request.ip }, request.log);
    return reply.code(201).send(await signIn(request, reply, user, "setup"));
  });

  // ---------------------------------------------------------------- signing in

  app.post(
    "/api/auth/login",
    { config: strictLimit },
    async (request, reply): Promise<LoginResponse | undefined> => {
      const input = parseBody(loginSchema, request, reply);
      if (!input) return;

      const [found] = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
      // A browser that signed in before is let through, so a stranger who guesses passwords
      // cannot keep the owner out. Its tries still count against the limit per address.
      const known = found ? await isKnownDevice(db, request, found.id) : false;
      if (!known) assertNotLocked(passwordTries, input.email);

      const valid = found
        ? await verifyPassword(found.passwordHash, input.password)
        : await fakeVerify(input.password);
      if (!found || !valid) {
        passwordTries.fail(input.email);
        await failed(request, found?.id ?? null, { email: input.email });
        throw new HttpError(401, "Email or password is wrong");
      }
      passwordTries.clear(input.email);

      const user: PublicUser = { id: found.id, email: found.email, name: found.name };
      const factors = await factorsOf(db, request, user.id);
      if (needsSecondFactor(factors)) {
        return {
          secondFactor: {
            ticket: tickets.add({ user, tries: 0 }),
            methods: secondFactorMethods(factors),
          },
        };
      }
      return signIn(request, reply, user, "password");
    },
  );

  app.post("/api/auth/login/code", { config: strictLimit }, async (request, reply) => {
    const input = parseBody(loginCodeSchema, request, reply);
    if (!input) return;
    const ticket = tickets.get(input.ticket);
    if (!ticket || ticket.tries >= 5) {
      throw new HttpError(401, "This sign-in expired. Start again with your password.");
    }
    assertNotLocked(codeTries, ticket.user.id);
    ticket.tries += 1;
    const method = await acceptCode(db, config.NOCAP_SECRET, ticket.user.id, input.code);
    if (!method) {
      codeTries.fail(ticket.user.id);
      await failed(request, ticket.user.id, { email: ticket.user.email, step: "code" });
      throw new HttpError(401, "That code is wrong or was already used.");
    }
    // Two requests with two valid codes must not both use the same ticket.
    if (!tickets.take(input.ticket)) throw new HttpError(401, "This sign-in expired.");
    codeTries.clear(ticket.user.id);
    return signIn(request, reply, ticket.user, method);
  });

  app.post("/api/auth/passkey/options", { config: strictLimit }, async (request) =>
    passkeys.signOptions(request, "login"),
  );

  app.post("/api/auth/passkey/login", { config: strictLimit }, async (request, reply) => {
    const input = parseBody(passkeyLoginSchema, request, reply);
    if (!input) return;
    const user = await passkeys.verify(request, "login", input);
    return signIn(request, reply, user, "passkey");
  });

  app.post("/api/auth/logout", { preHandler: requireAuth }, async (request, reply) => {
    if (request.session) await deleteSession(db, request.session.id);
    await audit(
      db,
      { action: "auth.logout", userId: request.user?.id, ip: request.ip },
      request.log,
    );
    clearSessionCookie(request, reply);
    return reply.code(204).send();
  });

  app.get("/api/auth/me", { preHandler: requireAuth }, async (request) => {
    return { user: request.user };
  });

  // ---------------------------------------------------------------- confirming it is you

  const needsCode = (factors: Factors) => factors.totp || factors.recoveryLeft > 0;

  app.get(
    "/api/auth/confirm",
    { preHandler: requireAuth },
    async (request): Promise<ConfirmMethods> => {
      const factors = await factorsOf(db, request, request.user!.id);
      return {
        passkey: factors.passkeysHere > 0,
        code: needsSecondFactor(factors) && needsCode(factors),
      };
    },
  );

  app.post(
    "/api/auth/confirm",
    { preHandler: requireAuth, config: strictLimit },
    async (request, reply) => {
      const input = parseBody(confirmSchema, request, reply);
      if (!input) return;
      const user = request.user!;
      assertNotLocked(confirmTries, user.id);
      const [row] = await db.select().from(users).where(eq(users.id, user.id));
      const wrong = async (field: "password" | "code", message: string) => {
        confirmTries.fail(user.id);
        await audit(
          db,
          { action: "auth.confirm_failed", userId: user.id, ip: request.ip },
          request.log,
        );
        return reply
          .code(400)
          .send({ error: "Check the highlighted fields", fields: { [field]: message } });
      };
      if (!row || !(await verifyPassword(row.passwordHash, input.password))) {
        return wrong("password", "Wrong password");
      }
      if (
        needsSecondFactor(await factorsOf(db, request, user.id)) &&
        !(input.code && (await acceptCode(db, config.NOCAP_SECRET, user.id, input.code)))
      ) {
        return wrong("code", "Enter a current code from your app, or a recovery code");
      }
      confirmTries.clear(user.id);
      await markConfirmed(db, request.session!.id);
      return reply.code(204).send();
    },
  );

  app.post("/api/auth/confirm/passkey/options", { preHandler: requireAuth }, async (request) =>
    passkeys.signOptions(request, "confirm", {
      userId: request.user!.id,
      sessionId: request.session!.id,
    }),
  );

  app.post(
    "/api/auth/confirm/passkey",
    { preHandler: requireAuth, config: strictLimit },
    async (request, reply) => {
      const input = parseBody(passkeyLoginSchema, request, reply);
      if (!input) return;
      const owner = await passkeys.verify(request, "confirm", input, request.session!.id);
      if (owner.id !== request.user!.id) throw new HttpError(403, "That is not your passkey.");
      await markConfirmed(db, request.session!.id);
      return reply.code(204).send();
    },
  );
}
