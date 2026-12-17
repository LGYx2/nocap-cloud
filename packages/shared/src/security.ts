import { z } from "zod";
import type { PublicUser } from "./index";
import { PASSWORD_MIN_LENGTH } from "./constants";

// ---------------------------------------------------------------- signing in

/** Ways to finish a sign-in after the password, or to confirm an action. */
export type SecondFactor = "totp" | "passkey" | "recovery";

/** Either signed in, or the password was right and a second step is needed. */
export type LoginResponse =
  { user: PublicUser } | { secondFactor: { ticket: string; methods: SecondFactor[] } };

/** A 6-digit code from an authenticator app, or a recovery code. */
const code = z.string().trim().min(6, { error: "Enter the code" }).max(40);

export const loginCodeSchema = z.object({ ticket: z.string().max(100), code });

/** What the browser's passkey API returns. The server checks every part of it. */
const credential = z.looseObject({ id: z.string().max(1400) });

export const passkeyLoginSchema = z.object({
  challengeId: z.string().max(100),
  credential,
});
export const passkeyAddSchema = passkeyLoginSchema.extend({
  name: z.string().trim().min(1, { error: "Give the passkey a name" }).max(60),
});

/** Password, plus a code when two-factor sign in is on. */
export const confirmSchema = z.object({
  password: z.string().min(1, { error: "Enter your password" }).max(200),
  code: z.string().trim().max(40).optional(),
});
export type ConfirmInput = z.infer<typeof confirmSchema>;

export interface ConfirmMethods {
  /** This account has a passkey that works on this address. */
  passkey: boolean;
  /** The password must come with a code. */
  code: boolean;
}

// ---------------------------------------------------------------- account security

export const totpEnableSchema = z.object({ code });

export const passwordChangeSchema = z.object({
  password: z
    .string()
    .min(PASSWORD_MIN_LENGTH, { error: `Use at least ${PASSWORD_MIN_LENGTH} characters` })
    .max(200),
});

export interface Passkey {
  id: string;
  name: string;
  /** Address it was made for. Passkeys do not work on any other. */
  rpId: string;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface SessionInfo {
  id: string;
  current: boolean;
  ip: string | null;
  /** Like "Chrome on Windows". */
  device: string;
  lastSeenAt: string;
  createdAt: string;
}

export interface SecurityOverview {
  totpEnabled: boolean;
  passkeys: Passkey[];
  recoveryCodesLeft: number;
  sessions: SessionInfo[];
  /** Browsers allow passkeys only over HTTPS with a domain name (or on localhost). */
  passkeysAvailable: boolean;
}

export interface TotpSetup {
  secret: string;
  /** otpauth:// address for the QR code. */
  uri: string;
}

// ---------------------------------------------------------------- allowed addresses

export interface AccessSettings {
  /** Addresses or ranges that can use the panel. Empty means anyone can reach the sign-in page. */
  allowed: string[];
  /** The address this request came from. */
  current: string;
}

export const accessSettingsSchema = z.object({
  allowed: z
    .array(
      z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()], {
        error: "Use an address like 203.0.113.7 or a range like 10.8.0.0/24",
      }),
    )
    .max(50, { error: "Up to 50 addresses" }),
});

// ---------------------------------------------------------------- activity

export interface ActivityEntry {
  id: string;
  seq: number;
  action: string;
  user: string | null;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown> | null;
  ip: string | null;
  createdAt: string;
}

export interface ActivityPage {
  entries: ActivityEntry[];
  /** Pass as `before` to get older entries; null at the end. */
  next: number | null;
}

/** Result of checking the log's chain of hashes. */
export interface ActivityCheck {
  ok: boolean;
  checked: number;
  /** Entry where the chain breaks, when it does. */
  brokenAt: number | null;
}
