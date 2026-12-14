// Passkeys (WebAuthn). The checks of signatures and challenges come from @simplewebauthn/server;
// this file decides which address counts, stores the public keys and keeps the challenges.
import { isIP } from "node:net";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { and, eq } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { passkeys, users, type Database } from "@nocap/db";
import type { PublicUser } from "@nocap/shared";
import { HttpError } from "../http";
import { Pending } from "./pending";

type Purpose = "login" | "confirm" | "add";
interface Challenge {
  challenge: string;
  purpose: Purpose;
  rpId: string;
  /** For "confirm" and "add": only the session that asked can answer. */
  sessionId: string | null;
}

/** Browsers allow passkeys on HTTPS with a domain name, and on localhost. */
export function passkeysAvailable(request: FastifyRequest): boolean {
  const host = request.hostname;
  if (host === "localhost") return true;
  return request.protocol === "https" && isIP(host.replace(/^\[|\]$/g, "")) === 0;
}

/** The address the browser must have signed. The host was already checked against Origin. */
function expectedOrigin(request: FastifyRequest): string {
  const origin = request.headers.origin;
  if (origin && URL.canParse(origin) && new URL(origin).hostname === request.hostname) {
    return origin;
  }
  return `${request.protocol}://${request.host}`;
}

type RegistrationResponse = Parameters<typeof verifyRegistrationResponse>[0]["response"];
type AuthenticationResponse = Parameters<typeof verifyAuthenticationResponse>[0]["response"];

export class PasskeyService {
  private readonly pending = new Pending<Challenge>(5 * 60_000);

  constructor(private readonly db: Database) {}

  private assertAvailable(request: FastifyRequest): void {
    if (passkeysAvailable(request)) return;
    throw new HttpError(409, "Passkeys need the panel to be on a domain with HTTPS.");
  }

  async addOptions(request: FastifyRequest, user: PublicUser, sessionId: string) {
    this.assertAvailable(request);
    const rpId = request.hostname;
    const existing = await this.db.select().from(passkeys).where(eq(passkeys.userId, user.id));
    const options = await generateRegistrationOptions({
      rpName: "Nocap Cloud",
      rpID: rpId,
      userName: user.email,
      userDisplayName: user.name,
      userID: new TextEncoder().encode(user.id),
      attestationType: "none",
      excludeCredentials: existing
        .filter((key) => key.rpId === rpId)
        .map((key) => ({ id: key.id, transports: key.transports ?? undefined })),
      // The device must check the person (fingerprint, face or PIN), so a passkey is two factors.
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    const challengeId = this.pending.add({
      challenge: options.challenge,
      purpose: "add",
      rpId,
      sessionId,
    });
    return { challengeId, options };
  }

  async add(
    request: FastifyRequest,
    user: PublicUser,
    sessionId: string,
    input: { challengeId: string; credential: unknown; name: string },
  ): Promise<string> {
    const pending = this.take(input.challengeId, "add", sessionId);
    const result = await verifyRegistrationResponse({
      response: input.credential as RegistrationResponse,
      expectedChallenge: pending.challenge,
      expectedOrigin: expectedOrigin(request),
      expectedRPID: pending.rpId,
      requireUserVerification: true,
    }).catch(() => null);
    if (!result?.verified) throw new HttpError(400, "That passkey could not be added. Try again.");
    const { credential } = result.registrationInfo;
    const added = await this.db
      .insert(passkeys)
      .values({
        id: credential.id,
        userId: user.id,
        name: input.name,
        publicKey: Buffer.from(credential.publicKey).toString("base64url"),
        counter: credential.counter,
        transports: credential.transports ?? null,
        rpId: pending.rpId,
      })
      .onConflictDoNothing()
      .returning({ id: passkeys.id });
    if (added.length === 0) throw new HttpError(409, "That passkey is already added.");
    return credential.id;
  }

  /** Options for signing in (any passkey on the device) or confirming (only this person's). */
  async signOptions(
    request: FastifyRequest,
    purpose: "login" | "confirm",
    who?: { userId: string; sessionId: string },
  ) {
    this.assertAvailable(request);
    const rpId = request.hostname;
    const own = who
      ? await this.db
          .select()
          .from(passkeys)
          .where(and(eq(passkeys.userId, who.userId), eq(passkeys.rpId, rpId)))
      : [];
    const options = await generateAuthenticationOptions({
      rpID: rpId,
      userVerification: "required",
      allowCredentials: who
        ? own.map((key) => ({ id: key.id, transports: key.transports ?? undefined }))
        : undefined,
    });
    const challengeId = this.pending.add({
      challenge: options.challenge,
      purpose,
      rpId,
      sessionId: who?.sessionId ?? null,
    });
    return { challengeId, options };
  }

  /** Checks a signature and returns whose passkey it was. */
  async verify(
    request: FastifyRequest,
    purpose: "login" | "confirm",
    input: { challengeId: string; credential: unknown },
    sessionId: string | null = null,
  ): Promise<PublicUser> {
    const refused = new HttpError(401, "That passkey did not work. Try again.");
    const pending = this.take(input.challengeId, purpose, sessionId);
    const response = input.credential as AuthenticationResponse;
    const [row] = await this.db
      .select({ key: passkeys, user: { id: users.id, email: users.email, name: users.name } })
      .from(passkeys)
      .innerJoin(users, eq(users.id, passkeys.userId))
      .where(and(eq(passkeys.id, response.id), eq(passkeys.rpId, pending.rpId)));
    if (!row) throw refused;
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: pending.challenge,
      expectedOrigin: expectedOrigin(request),
      expectedRPID: row.key.rpId,
      requireUserVerification: true,
      credential: {
        id: row.key.id,
        publicKey: new Uint8Array(Buffer.from(row.key.publicKey, "base64url")),
        counter: row.key.counter,
        transports: row.key.transports ?? undefined,
      },
    }).catch(() => null);
    if (!result?.verified) throw refused;
    await this.db
      .update(passkeys)
      .set({ counter: result.authenticationInfo.newCounter, lastUsedAt: new Date() })
      .where(eq(passkeys.id, row.key.id));
    return row.user;
  }

  private take(id: string, purpose: Purpose, sessionId: string | null): Challenge {
    const pending = this.pending.take(id);
    if (!pending || pending.purpose !== purpose || pending.sessionId !== sessionId) {
      throw new HttpError(400, "This passkey request expired. Try again.");
    }
    return pending;
  }
}
