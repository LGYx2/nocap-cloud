// What a person needs besides the password: codes from an app, passkeys and recovery codes.
import { randomBytes } from "node:crypto";
import { and, count, eq, isNull, lt, or } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { passkeys, recoveryCodes, users, type Database } from "@nocap/db";
import type { SecondFactor } from "@nocap/shared";
import { secretBox } from "../crypto";
import { passkeysAvailable } from "./passkeys";
import { hashToken } from "./sessions";
import { matchTotp, toBase32 } from "./totp";

const RECOVERY_CODES = 10;

export interface Factors {
  totp: boolean;
  /** Any passkey, on any address. */
  passkeys: number;
  /** Passkeys that work on the address of this request. */
  passkeysHere: number;
  recoveryLeft: number;
}

export async function factorsOf(
  db: Database,
  request: FastifyRequest,
  userId: string,
): Promise<Factors> {
  const [user] = await db
    .select({ totpEnabledAt: users.totpEnabledAt })
    .from(users)
    .where(eq(users.id, userId));
  const keys = await db
    .select({ rpId: passkeys.rpId })
    .from(passkeys)
    .where(eq(passkeys.userId, userId));
  const [codes] = await db
    .select({ n: count() })
    .from(recoveryCodes)
    .where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)));
  return {
    totp: Boolean(user?.totpEnabledAt),
    passkeys: keys.length,
    passkeysHere: passkeysAvailable(request)
      ? keys.filter((key) => key.rpId === request.hostname).length
      : 0,
    recoveryLeft: codes?.n ?? 0,
  };
}

/** A password alone is not enough for this account. */
export const needsSecondFactor = (factors: Factors) => factors.totp || factors.passkeys > 0;

export function secondFactorMethods(factors: Factors): SecondFactor[] {
  const methods: SecondFactor[] = [];
  if (factors.passkeysHere > 0) methods.push("passkey");
  if (factors.totp) methods.push("totp");
  if (factors.recoveryLeft > 0) methods.push("recovery");
  return methods;
}

/** Accepts a code from the app or a recovery code. Either works only once. */
export async function acceptCode(
  db: Database,
  secret: string | undefined,
  userId: string,
  input: string,
): Promise<"totp" | "recovery" | null> {
  const code = input.replace(/[\s-]/g, "").toUpperCase();
  if (/^\d{6}$/.test(code)) {
    const [user] = await db
      .select({ secretEnc: users.totpSecretEnc, enabledAt: users.totpEnabledAt })
      .from(users)
      .where(eq(users.id, userId));
    if (!user?.secretEnc || !user.enabledAt) return null;
    const step = matchTotp(secretBox(secret).open(user.secretEnc), code);
    return step !== null && (await spendStep(db, userId, step)) ? "totp" : null;
  }
  const used = await db
    .update(recoveryCodes)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(recoveryCodes.userId, userId),
        eq(recoveryCodes.codeHash, hashToken(code)),
        isNull(recoveryCodes.usedAt),
      ),
    )
    .returning({ id: recoveryCodes.id });
  return used.length > 0 ? "recovery" : null;
}

/** Marks a 30-second step as used. One update decides, so a code never works twice. */
export async function spendStep(db: Database, userId: string, step: number): Promise<boolean> {
  const rows = await db
    .update(users)
    .set({ totpLastStep: step })
    .where(and(eq(users.id, userId), or(isNull(users.totpLastStep), lt(users.totpLastStep, step))))
    .returning({ id: users.id });
  return rows.length > 0;
}

/** Replaces all recovery codes. This is the only time the codes themselves exist. */
export async function newRecoveryCodes(db: Database, userId: string): Promise<string[]> {
  // 80 random bits each, so a plain hash is enough to store them.
  const codes = Array.from({ length: RECOVERY_CODES }, () => toBase32(randomBytes(10)));
  await db.transaction(async (tx) => {
    await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
    await tx
      .insert(recoveryCodes)
      .values(codes.map((code) => ({ userId, codeHash: hashToken(code) })));
  });
  return codes.map((code) => (code.match(/.{4}/g) ?? []).join("-"));
}

/** Without a second factor left, old recovery codes have nothing to recover. */
export async function dropUnusedRecoveryCodes(db: Database, factors: Factors, userId: string) {
  if (!needsSecondFactor(factors)) {
    await db.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
  }
}
