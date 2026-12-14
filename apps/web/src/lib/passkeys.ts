import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import type { PublicUser } from "@nocap/shared";
import { api, DEMO } from "../api";

/** Browsers offer passkeys only over HTTPS and on localhost. */
export const passkeysSupported = () => DEMO || "PublicKeyCredential" in window;

interface Challenge<T> {
  challengeId: string;
  options: T;
}

// The demo has no server to check a signature, so it does not bother the device for one.
const demoCredential = { id: "demo" };

/** The browser code is only downloaded by people who use a passkey. */
async function sign(path: string) {
  const { challengeId, options } = await api<Challenge<PublicKeyCredentialRequestOptionsJSON>>(
    path,
    { method: "POST" },
  );
  if (DEMO) return { challengeId, credential: demoCredential };
  const { startAuthentication } = await import("@simplewebauthn/browser");
  return { challengeId, credential: await startAuthentication({ optionsJSON: options }) };
}

export async function signInWithPasskey(): Promise<{ user: PublicUser }> {
  const body = await sign("/api/auth/passkey/options");
  return api("/api/auth/passkey/login", { method: "POST", body });
}

export async function confirmWithPasskey(): Promise<void> {
  const body = await sign("/api/auth/confirm/passkey/options");
  await api("/api/auth/confirm/passkey", { method: "POST", body });
}

/** Adds a passkey on this device. Returns recovery codes when it is the first second step. */
export async function addPasskey(name: string): Promise<string[] | null> {
  const { challengeId, options } = await api<Challenge<PublicKeyCredentialCreationOptionsJSON>>(
    "/api/security/passkeys/options",
    { method: "POST" },
  );
  let credential: object = demoCredential;
  if (!DEMO) {
    const { startRegistration } = await import("@simplewebauthn/browser");
    credential = await startRegistration({ optionsJSON: options });
  }
  const { recoveryCodes } = await api<{ recoveryCodes: string[] | null }>(
    "/api/security/passkeys",
    { method: "POST", body: { challengeId, credential, name } },
  );
  return recoveryCodes;
}

/** A plain sentence for what went wrong; null when the person closed the browser's prompt. */
export function passkeyError(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  if (error.name === "NotAllowedError" || error.name === "AbortError") return null;
  if (error.name === "InvalidStateError") return "This device already has a passkey here.";
  return error.message;
}
