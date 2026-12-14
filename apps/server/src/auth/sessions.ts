import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, lt, ne, or } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { knownDevices, sessions, users, type Database } from "@nocap/db";
import type { PublicUser } from "@nocap/shared";

/**
 * Over HTTPS the cookie carries the __Host- prefix. Browsers then refuse a cookie with this name
 * from any other host, so an app on a neighbouring subdomain cannot plant its own session.
 */
const SESSION = "nocap_session";
const DEVICE = "nocap_device";
const cookieName = (request: FastifyRequest, base: string) =>
  request.protocol === "https" ? `__Host-${base}` : base;

const DAY = 24 * 60 * 60_000;
/** How often `lastSeenAt` is written, so reading a page does not mean writing a row each time. */
const TOUCH_EVERY = 5 * 60_000;
/** A confirmation opens secrets for this long. */
export const CONFIRM_FOR = 5 * 60_000;
/** A dangerous action must come this soon after the confirmation it uses up. */
export const CONFIRM_ONCE_FOR = 60_000;

/** The database stores only a hash, so a leaked database does not leak live sessions. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface SessionState {
  /** Hash of the token. Never sent to the browser. */
  id: string;
  publicId: string;
  confirmedAt: Date | null;
}

export async function createSession(
  db: Database,
  userId: string,
  options: { days: number; ip?: string; userAgent?: string },
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + options.days * DAY);
  await db.insert(sessions).values({
    id: hashToken(token),
    userId,
    expiresAt,
    lastSeenAt: now,
    // Signing in proves who it is, so secrets open right after it. Dangerous actions still ask.
    confirmedAt: now,
    ip: options.ip,
    userAgent: options.userAgent?.slice(0, 300),
  });
  return { token, expiresAt };
}

export function setSessionCookie(
  request: FastifyRequest,
  reply: FastifyReply,
  session: { token: string; expiresAt: Date },
): void {
  reply.setCookie(cookieName(request, SESSION), session.token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: request.protocol === "https",
    expires: session.expiresAt,
  });
}

export const readSessionToken = (request: FastifyRequest) =>
  request.cookies[cookieName(request, SESSION)];

export function clearSessionCookie(request: FastifyRequest, reply: FastifyReply): void {
  reply.clearCookie(cookieName(request, SESSION), {
    path: "/",
    secure: request.protocol === "https",
  });
}

/** The signed-in person and their session, or null when it ended or was not used for days. */
export async function findSession(
  db: Database,
  token: string,
  idleDays: number,
): Promise<{ user: PublicUser; session: SessionState } | null> {
  const now = Date.now();
  const [row] = await db
    .select({
      user: { id: users.id, email: users.email, name: users.name },
      session: {
        id: sessions.id,
        publicId: sessions.publicId,
        confirmedAt: sessions.confirmedAt,
      },
      lastSeenAt: sessions.lastSeenAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.id, hashToken(token)),
        gt(sessions.expiresAt, new Date(now)),
        gt(sessions.lastSeenAt, new Date(now - idleDays * DAY)),
      ),
    )
    .limit(1);
  if (!row) return null;
  if (now - row.lastSeenAt.getTime() > TOUCH_EVERY) {
    await db
      .update(sessions)
      .set({ lastSeenAt: new Date(now) })
      .where(eq(sessions.id, row.session.id));
  }
  return { user: row.user, session: row.session };
}

/** Remembers that the person just proved who they are. */
export async function markConfirmed(db: Database, sessionId: string): Promise<void> {
  const now = new Date();
  await db
    .update(sessions)
    .set({ confirmedAt: now, confirmationUnusedAt: now })
    .where(eq(sessions.id, sessionId));
}

/** Uses up a fresh confirmation. One update decides, so two requests cannot share it. */
export async function spendConfirmation(db: Database, sessionId: string): Promise<boolean> {
  const rows = await db
    .update(sessions)
    .set({ confirmationUnusedAt: null })
    .where(
      and(
        eq(sessions.id, sessionId),
        gt(sessions.confirmationUnusedAt, new Date(Date.now() - CONFIRM_ONCE_FOR)),
      ),
    )
    .returning({ id: sessions.id });
  return rows.length > 0;
}

export async function deleteSession(db: Database, id: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, id));
}

/** Signs the person out everywhere else, as after a password change. */
export async function deleteOtherSessions(
  db: Database,
  userId: string,
  keepId: string,
): Promise<number> {
  const rows = await db
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), ne(sessions.id, keepId)))
    .returning({ id: sessions.id });
  return rows.length;
}

export async function deleteExpiredSessions(db: Database, idleDays: number): Promise<void> {
  const now = Date.now();
  await db
    .delete(sessions)
    .where(
      or(
        lt(sessions.expiresAt, new Date(now)),
        lt(sessions.lastSeenAt, new Date(now - idleDays * DAY)),
      ),
    );
}

// ---------------------------------------------------------------- known devices

/** Whether this browser has signed in as this person before. */
export async function isKnownDevice(
  db: Database,
  request: FastifyRequest,
  userId: string,
): Promise<boolean> {
  const token = request.cookies[cookieName(request, DEVICE)];
  if (!token) return false;
  const rows = await db
    .select({ id: knownDevices.id })
    .from(knownDevices)
    .where(and(eq(knownDevices.id, hashToken(token)), eq(knownDevices.userId, userId)));
  return rows.length > 0;
}

export async function rememberDevice(
  db: Database,
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  await db.insert(knownDevices).values({ id: hashToken(token), userId });
  reply.setCookie(cookieName(request, DEVICE), token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: request.protocol === "https",
    maxAge: 365 * 24 * 60 * 60,
  });
}

/** "Chrome on Windows", for lists and alerts. */
export function deviceName(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const browser =
    (/\bEdgA?\//.test(ua) && "Edge") ||
    (/\bOPR\//.test(ua) && "Opera") ||
    (/\bFirefox\/|\bFxiOS\//.test(ua) && "Firefox") ||
    (/\bChrome\/|\bCriOS\//.test(ua) && "Chrome") ||
    (/\bSafari\//.test(ua) && "Safari") ||
    "Unknown browser";
  const system =
    (/iPhone/.test(ua) && "iPhone") ||
    (/iPad/.test(ua) && "iPad") ||
    (/Android/.test(ua) && "Android") ||
    (/Windows/.test(ua) && "Windows") ||
    (/Mac OS X/.test(ua) && "Mac") ||
    (/Linux/.test(ua) && "Linux") ||
    null;
  return system ? `${browser} on ${system}` : browser;
}
