import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { auditLogs, gitProviders, sessions, settings, users } from "@nocap/db";
import type { SecurityOverview } from "@nocap/shared";
import { Throttle } from "../src/auth/throttle";
import { fromBase32, matchTotp, toBase32, totpCode, totpStep } from "../src/auth/totp";
import { loadConfig } from "../src/config";
import { SecretBox } from "../src/crypto";
import { GitService } from "../src/git";
import { resetAccess } from "../src/reset-access";
import { admin, confirm, cookies, createTestApp, type TestContext } from "./helpers";
import { SoftPasskey } from "./soft-passkey";

const HOST = "panel.example.com";
const ORIGIN = `https://${HOST}`;
/** As Traefik forwards a visit to the panel's domain. */
const proxied = { host: HOST, "x-forwarded-proto": "https", "x-forwarded-host": HOST };

let t: TestContext;
let cookie: string;

interface Extra {
  cookie?: string;
  headers?: Record<string, string>;
}
const send = (
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  body?: object,
  extra: Extra = {},
) =>
  t.app.inject({
    method,
    url,
    payload: body,
    remoteAddress: "10.0.0.2",
    headers: { ...proxied, cookie: extra.cookie ?? cookie, ...extra.headers },
  });

const signIn = (extra: Extra = {}, password = admin.password) =>
  send("POST", "/api/auth/login", { email: admin.email, password }, { cookie: "", ...extra });
const from = (ip: string) => ({ headers: { "x-forwarded-for": ip } });

beforeEach(async () => {
  t = await createTestApp();
  const res = await t.app.inject({
    method: "POST",
    url: "/api/setup",
    payload: admin,
    headers: proxied,
    remoteAddress: "10.0.0.2",
  });
  cookie = cookies(res.headers["set-cookie"]);
});

afterEach(async () => {
  await t.close();
});

async function turnOnCodes(): Promise<{ secret: string; recoveryCodes: string[] }> {
  await confirm(t);
  const { secret, uri } = (await send("POST", "/api/security/totp")).json();
  expect(uri).toContain(`secret=${secret}`);
  // The step before this one, so the test can use the current code right after.
  const code = totpCode(secret, totpStep() - 1);
  const res = await send("POST", "/api/security/totp/enable", { code });
  expect(res.statusCode).toBe(200);
  return { secret, recoveryCodes: res.json().recoveryCodes };
}

async function addPasskey(key: SoftPasskey): Promise<string[] | null> {
  await confirm(t);
  const { challengeId, options } = (await send("POST", "/api/security/passkeys/options")).json();
  const res = await send("POST", "/api/security/passkeys", {
    challengeId,
    credential: key.create(options),
    name: "Laptop",
  });
  expect(res.statusCode).toBe(201);
  return res.json().recoveryCodes;
}

async function createApp(): Promise<string> {
  const { project } = (await send("POST", "/api/projects", { name: "Shop" })).json();
  const res = await send("POST", `/api/projects/${project.id}/applications`, {
    source: "image",
    name: "Web",
    image: "nginx:alpine",
  });
  return res.json().application.id;
}

describe("codes", () => {
  const secret = toBase32(Buffer.from("12345678901234567890"));

  it("matches the RFC 6238 test values", () => {
    expect(fromBase32(secret).toString()).toBe("12345678901234567890");
    expect(totpCode(secret, Math.floor(59 / 30))).toBe("287082");
    expect(totpCode(secret, Math.floor(1111111109 / 30))).toBe("081804");
    expect(totpCode(secret, Math.floor(20000000000 / 30))).toBe("353130");
  });

  it("accepts one step either side and nothing further", () => {
    const now = 1_700_000_000_000;
    const step = totpStep(now);
    expect(matchTotp(secret, totpCode(secret, step - 1), now)).toBe(step - 1);
    expect(matchTotp(secret, totpCode(secret, step + 1), now)).toBe(step + 1);
    expect(matchTotp(secret, totpCode(secret, step - 2), now)).toBeNull();
    expect(matchTotp(secret, "12345", now)).toBeNull();
  });
});

describe("setup code", () => {
  it("only lets someone with the installer's code create the admin", async () => {
    const fresh = await createTestApp({ NOCAP_SETUP_CODE: "a1b2c3d4e5f60718" });
    try {
      const setup = (code?: string) =>
        fresh.app.inject({ method: "POST", url: "/api/setup", payload: { ...admin, code } });
      const status = await fresh.app.inject({ method: "GET", url: "/api/setup/status" });
      expect(status.json()).toEqual({ needsSetup: true, codeRequired: true });
      expect((await setup()).json().fields.code).toBeTruthy();
      expect((await setup("a1b2c3d4e5f60719")).statusCode).toBe(400);
      expect((await setup("a1b2c3d4e5f60718")).statusCode).toBe(201);
    } finally {
      await fresh.close();
    }
  });

  it("makes its own code in production when none is set", async () => {
    const fresh = await createTestApp({ NODE_ENV: "production" });
    try {
      const status = await fresh.app.inject({ method: "GET", url: "/api/setup/status" });
      expect(status.json().codeRequired).toBe(true);
    } finally {
      await fresh.close();
    }
  });
});

describe("requests from other sites", () => {
  it("refuses changes from a neighbouring subdomain, with or without Sec-Fetch-Site", async () => {
    const logout = (headers: Record<string, string>) =>
      send("POST", "/api/auth/logout", undefined, { headers });
    expect((await logout({ "sec-fetch-site": "same-site" })).statusCode).toBe(403);
    expect((await logout({ origin: "https://evil.example.com" })).statusCode).toBe(403);
    expect((await logout({ origin: "null" })).statusCode).toBe(403);
    expect((await send("GET", "/api/auth/me")).statusCode).toBe(200);
    expect((await logout({ origin: ORIGIN })).statusCode).toBe(204);
  });

  it("uses a __Host- cookie over HTTPS and ignores the plain name there", async () => {
    expect(cookie).toContain("__Host-nocap_session=");
    const planted = { cookie: cookie.replaceAll("__Host-", "") };
    expect((await send("GET", "/api/auth/me", undefined, planted)).statusCode).toBe(401);
  });

  it("keeps API answers out of caches and turns on HSTS", async () => {
    const res = await send("GET", "/api/auth/me");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["strict-transport-security"]).toContain("max-age=");
  });
});

describe("guessing passwords", () => {
  it("makes strangers wait after ten wrong tries from many addresses, not the owner", async () => {
    for (let i = 0; i < 10; i++) {
      expect((await signIn(from(`203.0.113.${i}`), "wrong")).statusCode).toBe(401);
    }
    const stranger = await signIn(from("203.0.113.99"));
    expect(stranger.statusCode).toBe(429);
    expect(stranger.json().error).toContain("Wait 1 minute");
    expect((await signIn({ cookie, ...from("203.0.113.98") })).statusCode).toBe(200);
  });

  it("doubles the wait up to a limit and forgets after a day", () => {
    const throttle = new Throttle(2, 1000, 3000);
    const waits = [0, 0, 0, 0].map((at) => {
      throttle.fail("a", at);
      return throttle.wait("a", at);
    });
    expect(waits).toEqual([0, 1000, 2000, 3000]);
    throttle.fail("a", 90_000_000);
    expect(throttle.wait("a", 90_000_000)).toBe(0);
  });
});

describe("two-factor codes", () => {
  const finish = (ticket: string, code: string, extra?: Extra) =>
    send("POST", "/api/auth/login/code", { ticket, code }, extra);

  it("asks for a code after the password and accepts each code once", async () => {
    const { secret } = await turnOnCodes();
    const [row] = await t.db.select().from(users);
    expect(row?.totpSecretEnc).not.toContain(secret);

    const first = await signIn();
    expect(first.headers["set-cookie"]).toBeUndefined();
    const { ticket, methods } = first.json().secondFactor;
    expect(methods).toEqual(["totp", "recovery"]);

    const code = totpCode(secret, totpStep());
    expect((await finish(ticket, "000000")).statusCode).toBe(401);
    const right = await finish(ticket, code);
    expect(right.statusCode).toBe(200);
    expect(cookies(right.headers["set-cookie"])).toContain("nocap_session=");

    // The ticket is spent, and so is the code.
    expect((await finish(ticket, code)).statusCode).toBe(401);
    const again = (await signIn()).json().secondFactor.ticket;
    expect((await finish(again, code)).statusCode).toBe(401);
  });

  it("signs in with a recovery code, once, however it is typed", async () => {
    const { recoveryCodes } = await turnOnCodes();
    expect(recoveryCodes).toHaveLength(10);
    const code = ` ${recoveryCodes[0]?.toLowerCase().replaceAll("-", " ")} `;
    const use = async () => finish((await signIn()).json().secondFactor.ticket, code);
    expect((await use()).statusCode).toBe(200);
    expect((await use()).statusCode).toBe(401);
    const overview = (await send("GET", "/api/security")).json() as SecurityOverview;
    expect(overview.recoveryCodesLeft).toBe(9);
  });

  it("slows down someone who has the password and guesses codes", async () => {
    await turnOnCodes();
    const answers: number[] = [];
    for (let i = 0; i < 6; i++) {
      const extra = from(`203.0.113.${i}`);
      const { ticket } = (await signIn(extra)).json().secondFactor;
      answers.push((await finish(ticket, `00000${i}`, extra)).statusCode);
    }
    expect(answers).toEqual([401, 401, 401, 401, 401, 429]);
  });
});

describe("passkeys", () => {
  it("adds one, signs in with it and gives recovery codes the first time", async () => {
    const key = new SoftPasskey(HOST, ORIGIN);
    expect(await addPasskey(key)).toHaveLength(10);
    expect(await addPasskey(new SoftPasskey(HOST, ORIGIN))).toBeNull();

    const { challengeId, options } = (await send("POST", "/api/auth/passkey/options")).json();
    const answer = { challengeId, credential: key.get(options) };
    const res = await send("POST", "/api/auth/passkey/login", answer);
    expect(res.statusCode).toBe(200);
    expect(res.json().user.email).toBe(admin.email);
    // The same signature again: the challenge is gone.
    expect((await send("POST", "/api/auth/passkey/login", answer)).statusCode).toBe(400);

    // A password is no longer enough.
    expect((await signIn()).json().secondFactor.methods).toEqual(["passkey", "recovery"]);
  });

  it("refuses signatures from another site, another key or an unchecked person", async () => {
    const key = new SoftPasskey(HOST, ORIGIN);
    await addPasskey(key);
    const attempt = async (device: SoftPasskey) => {
      const { challengeId, options } = (await send("POST", "/api/auth/passkey/options")).json();
      const id = key.id.toString("base64url");
      const credential = { ...device.get(options), id, rawId: id };
      const res = await send("POST", "/api/auth/passkey/login", { challengeId, credential });
      return res.statusCode;
    };
    const evil = "https://evil.example";
    expect(await attempt(key.misused({ rpId: "evil.example", origin: evil }))).toBe(401);
    expect(await attempt(key.misused({ origin: evil }))).toBe(401);
    expect(await attempt(key.misused({ verifiesUser: false }))).toBe(401);
    expect(await attempt(new SoftPasskey(HOST, ORIGIN))).toBe(401);
    expect(await attempt(key.misused({}))).toBe(401); // a copy with an older counter
    for (let i = 0; i < 2; i++) expect(await attempt(key)).toBe(200);
  });

  it("offers passkeys on a domain or localhost, not on a plain address", async () => {
    const options = (host: string) =>
      t.app.inject({ method: "POST", url: "/api/auth/passkey/options", headers: { host } });
    expect((await options("localhost:3000")).statusCode).toBe(200);
    expect((await options("203.0.113.5:3000")).statusCode).toBe(409);
    expect((await options("panel.example.com")).statusCode).toBe(409); // plain HTTP
  });
});

describe("confirming it is you", () => {
  const changePassword = () =>
    send("PUT", "/api/security/password", { password: "another long password" });

  it("asks again for every dangerous action, even right after signing in", async () => {
    expect((await changePassword()).json()).toMatchObject({ confirm: true });
    const wrong = await send("POST", "/api/auth/confirm", { password: "wrong" });
    expect(wrong.json().fields.password).toBeTruthy();
    const ok = await send("POST", "/api/auth/confirm", { password: admin.password });
    expect(ok.statusCode).toBe(204);
    expect((await changePassword()).statusCode).toBe(200);
    expect((await changePassword()).statusCode).toBe(403);
  });

  it("lets only one of two parallel requests use a confirmation", async () => {
    await confirm(t);
    const both = await Promise.all([changePassword(), changePassword()]);
    expect(both.map((res) => res.statusCode).sort()).toEqual([200, 403]);
  });

  it("confirms with a passkey, but not with a signature from the sign-in page", async () => {
    const key = new SoftPasskey(HOST, ORIGIN);
    await addPasskey(key);
    expect((await send("GET", "/api/auth/confirm")).json()).toEqual({ passkey: true, code: true });

    const login = (await send("POST", "/api/auth/passkey/options")).json();
    const crossed = await send("POST", "/api/auth/confirm/passkey", {
      challengeId: login.challengeId,
      credential: key.get(login.options),
    });
    expect(crossed.statusCode).toBe(400);

    const asked = (await send("POST", "/api/auth/confirm/passkey/options")).json();
    expect(asked.options.allowCredentials).toHaveLength(1);
    const ok = await send("POST", "/api/auth/confirm/passkey", {
      challengeId: asked.challengeId,
      credential: key.get(asked.options),
    });
    expect(ok.statusCode).toBe(204);
    expect((await changePassword()).statusCode).toBe(200);
  });

  it("wants a code with the password once a second factor is on", async () => {
    const { secret } = await turnOnCodes();
    const without = await send("POST", "/api/auth/confirm", { password: admin.password });
    expect(without.json().fields.code).toBeTruthy();
    const code = totpCode(secret, totpStep());
    const both = await send("POST", "/api/auth/confirm", { password: admin.password, code });
    expect(both.statusCode).toBe(204);
  });

  it("hides variable values and the deploy hook a few minutes after signing in", async () => {
    const id = await createApp();
    const env = `/api/applications/${id}/env`;
    await send("PUT", env, { vars: [{ key: "API_KEY", value: "s3cret" }] });

    await t.db.update(sessions).set({ confirmedAt: new Date(Date.now() - 6 * 60_000) });
    expect((await send("GET", env)).json().vars).toEqual([
      { key: "API_KEY", value: null, build: false, run: true },
    ]);
    expect((await send("POST", `${env}/reveal`)).json()).toMatchObject({ confirm: true });
    expect((await send("GET", `/api/applications/${id}/deploy-token`)).statusCode).toBe(403);

    // Saving without the hidden value keeps it.
    await confirm(t);
    await send("PUT", env, { vars: [{ key: "API_KEY" }, { key: "MODE", value: "live" }] });
    expect((await send("POST", `${env}/reveal`)).json().vars).toEqual([
      { key: "API_KEY", value: "s3cret" },
      { key: "MODE", value: "live" },
    ]);
    expect((await send("PUT", env, { vars: [{ key: "NEW_ONE" }] })).statusCode).toBe(400);
  });
});

describe("sessions and devices", () => {
  const signedIn = async (other: string) =>
    (await send("GET", "/api/auth/me", undefined, { cookie: other })).statusCode === 200;

  it("lists sessions without their hashes and ends them", async () => {
    const other = cookies((await signIn()).headers["set-cookie"]);
    const list = ((await send("GET", "/api/security")).json() as SecurityOverview).sessions;
    expect(list).toHaveLength(2);
    const hashes = (await t.db.select().from(sessions)).map((row) => row.id);
    expect(list.some((session) => hashes.includes(session.id))).toBe(false);

    const target = list.find((session) => !session.current);
    expect((await send("DELETE", `/api/security/sessions/${target?.id}`)).statusCode).toBe(204);
    expect(await signedIn(other)).toBe(false);
    expect(await signedIn(cookie)).toBe(true);
  });

  it("signs out everywhere else after a password change", async () => {
    const other = cookies((await signIn()).headers["set-cookie"]);
    await confirm(t);
    await send("PUT", "/api/security/password", { password: "another long password" });
    expect(await signedIn(other)).toBe(false);
    expect(await signedIn(cookie)).toBe(true);
    expect((await signIn()).statusCode).toBe(401);
  });

  it("ends a session that was not used for days", async () => {
    await t.db.update(sessions).set({ lastSeenAt: new Date(Date.now() - 6 * 86_400_000) });
    expect(await signedIn(cookie)).toBe(false);
  });

  it("alerts about a new browser, not about a known one", async () => {
    await confirm(t);
    await send("POST", "/api/monitoring/channels", {
      type: "webhook",
      url: "https://hooks.example.com/x",
    });
    await signIn({ cookie });
    const chrome = "Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537";
    await signIn({ headers: { "user-agent": chrome } });
    await new Promise((done) => setTimeout(done, 100));
    expect(t.alerts).toHaveLength(1);
    expect(t.alerts[0]).toMatchObject({ event: "new_device" });
    expect(String(t.alerts[0]?.text)).toContain("Chrome on Windows");
  });
});

describe("allowed addresses", () => {
  it("closes the panel to others, and keeps webhooks and the owner in", async () => {
    await confirm(t);
    const lockout = await send("PUT", "/api/security/access", { allowed: ["192.0.2.1"] });
    expect(lockout.statusCode).toBe(400);
    const allowed = ["203.0.113.0/24", "2001:db8::/32"];
    const saved = await send("PUT", "/api/security/access", { allowed }, from("203.0.113.7"));
    expect(saved.statusCode).toBe(200);

    const me = async (ip: string) =>
      (await send("GET", "/api/auth/me", undefined, from(ip))).statusCode;
    expect(await me("203.0.113.8")).toBe(200);
    expect(await me("2001:db8::5")).toBe(200);
    expect(await me("198.51.100.1")).toBe(403);
    expect((await signIn(from("198.51.100.1"))).statusCode).toBe(403);
    const health = await send("GET", "/api/health", undefined, from("198.51.100.1"));
    expect(health.statusCode).toBe(200);
    const hook = `/api/hooks/deploy/${"0".repeat(64)}`;
    expect((await send("POST", hook, undefined, from("198.51.100.1"))).statusCode).toBe(404);
  });

  it("refuses things that are not addresses", async () => {
    await confirm(t);
    const res = await send("PUT", "/api/security/access", { allowed: ["example.com"] });
    expect(res.statusCode).toBe(400);
  });
});

describe("activity log", () => {
  const check = async () => (await send("GET", "/api/activity/check")).json();

  it("shows what happened and finds edits and missing entries", async () => {
    for (const name of ["One", "Two", "Three"]) await send("POST", "/api/projects", { name });
    const page = (await send("GET", "/api/activity")).json();
    expect(page.entries[0]).toMatchObject({ action: "project.created", user: admin.name });
    expect(page.entries[0]).not.toHaveProperty("hash");
    expect(await check()).toMatchObject({ ok: true, brokenAt: null });

    const rows = await t.db.select().from(auditLogs).orderBy(auditLogs.seq);
    const [, second] = rows;
    const last = rows.at(-1);
    if (!second || !last) throw new Error("Expected entries");
    await t.db.update(auditLogs).set({ ip: "1.2.3.4" }).where(eq(auditLogs.id, second.id));
    expect(await check()).toMatchObject({ ok: false, brokenAt: second.seq });
    await t.db.update(auditLogs).set({ ip: second.ip }).where(eq(auditLogs.id, second.id));
    expect((await check()).ok).toBe(true);

    await t.db.delete(auditLogs).where(eq(auditLogs.id, last.id));
    expect((await check()).ok).toBe(false);
  });

  it("stays intact when many things happen at once", async () => {
    await Promise.all(
      Array.from({ length: 12 }, (_, i) => send("POST", "/api/projects", { name: `P${i}` })),
    );
    expect((await check()).ok).toBe(true);
  });
});

describe("losing access", () => {
  it("resets the account from the server", async () => {
    await turnOnCodes();
    await addPasskey(new SoftPasskey(HOST, ORIGIN));
    const reset = await resetAccess(t.db);
    expect(reset?.email).toBe(admin.email);
    expect((await send("GET", "/api/auth/me")).statusCode).toBe(401);
    expect((await signIn()).statusCode).toBe(401);
    expect((await signIn({}, reset?.password)).json().user.email).toBe(admin.email);
  });
});

describe("where secrets may go", () => {
  it("never sends a Git token to another host", async () => {
    const secret = "test-secret-that-is-at-least-32-characters";
    const config = loadConfig({ DATABASE_URL: "x", NOCAP_SECRET: secret });
    const git = new GitService(t.db, config);
    const account = { baseUrl: "https://gitlab.com", token: "glpat-secret", username: "a" };
    const [row] = await t.db
      .insert(gitProviders)
      .values({
        type: "gitlab",
        name: "GitLab",
        configEnc: new SecretBox(secret).seal(JSON.stringify(account)),
      })
      .returning();
    const clone = (url: string) => git.cloneUrl(row?.id ?? "", url);
    await expect(clone("https://evil.example/a/b.git")).rejects.toThrow("only read repositories");
    await expect(clone("http://gitlab.com/a/b.git")).rejects.toThrow("only read repositories");
    expect((await clone("https://gitlab.com/a/b.git")).url).toContain("glpat-secret@gitlab.com");
  });

  it("does not let an app take the panel's domain", async () => {
    await t.db.insert(settings).values({ key: "panel_url", value: ORIGIN });
    const id = await createApp();
    const res = await send("POST", `/api/applications/${id}/domains`, { hostname: HOST });
    expect(res.json().fields.hostname).toContain("panel");
  });
});
