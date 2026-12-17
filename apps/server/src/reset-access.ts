// The way back in for an owner who lost their password, phone or passkey, or locked themselves out
// with the address list. Only someone with a shell on the server can run it:
//
//   docker exec nocap node dist/index.js reset-access
import { randomBytes } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { passkeys, recoveryCodes, sessions, settings, users, type Database } from "@nocap/db";
import { audit } from "./audit";
import { ALLOWED_KEY } from "./auth/access";
import { hashPassword } from "./auth/password";

export async function resetAccess(
  db: Database,
): Promise<{ email: string; password: string } | null> {
  const [admin] = await db.select().from(users).orderBy(asc(users.createdAt)).limit(1);
  if (!admin) return null;
  const password = randomBytes(15).toString("base64url");
  const passwordHash = await hashPassword(password);
  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ passwordHash, totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null })
      .where(eq(users.id, admin.id));
    await tx.delete(passkeys).where(eq(passkeys.userId, admin.id));
    await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, admin.id));
    await tx.delete(sessions).where(eq(sessions.userId, admin.id));
    await tx.delete(settings).where(eq(settings.key, ALLOWED_KEY));
  });
  await audit(db, { action: "security.access_reset", userId: admin.id });
  return { email: admin.email, password };
}
