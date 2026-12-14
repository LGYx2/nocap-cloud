import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { alertChannels, metrics, uptimeDays } from "@nocap/db";
import type { AlertRule, AlertSettings, Application, UptimeOverview } from "@nocap/shared";
import { isQuiet } from "../src/alerts";
import { dayOf } from "../src/monitor";
import { short } from "../src/runtime";
import { admin, confirm, createTestApp, sessionCookie, type TestContext } from "./helpers";

let t: TestContext;
let cookie: string;
let projectId: string;

beforeEach(async () => {
  t = await createTestApp();
  const res = await t.app.inject({ method: "POST", url: "/api/setup", payload: admin });
  cookie = sessionCookie(res.headers["set-cookie"]);
  projectId = (await call("POST", "/api/projects", { name: "Shop" })).json().project.id;
});

afterEach(async () => {
  await t.close();
});

function call(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) {
  return t.app.inject({ method, url, payload, headers: { cookie } });
}

async function deployedApp(name = "Docs", project = projectId): Promise<Application> {
  const app = (
    await call("POST", `/api/projects/${project}/applications`, {
      source: "image",
      name,
      image: "nginx:alpine",
    })
  ).json().application;
  await call("POST", `/api/applications/${app.id}/deploy`);
  await t.deployer.idle();
  return app;
}

async function channel(payload: object): Promise<string> {
  await confirm(t);
  const res = await call("POST", "/api/monitoring/channels", payload);
  expect(res.statusCode).toBe(201);
  return res.json().channel.id;
}

const hook = (name = "T1") =>
  channel({ type: "webhook", url: `https://hooks.example.com/${name}` });
const alertSettings = async (): Promise<AlertSettings> =>
  (await call("GET", "/api/monitoring/alerts")).json();
const uptime = async (query = ""): Promise<UptimeOverview> =>
  (await call("GET", `/api/monitoring/uptime${query}`)).json();

async function rule(payload: object): Promise<AlertRule> {
  const res = await call("POST", "/api/monitoring/rules", payload);
  expect(res.statusCode).toBe(201);
  return res.json().rule;
}

/** Switches off what a new install starts with, so a test only sees its own rule. */
async function noDefaults() {
  for (const { id } of (await alertSettings()).rules) {
    await call("DELETE", `/api/monitoring/rules/${id}`);
  }
}

describe("alert channels", () => {
  it("stores the address encrypted, never returns it, and needs a confirmation", async () => {
    const url = "https://hooks.slack.com/services/T1/secret-part";
    expect((await call("POST", "/api/monitoring/channels", { type: "slack", url })).json()).toEqual(
      expect.objectContaining({ confirm: true }),
    );
    const id = await channel({ type: "slack", url });
    const settings = await call("GET", "/api/monitoring/alerts");
    expect(settings.json().channels).toEqual([{ id, type: "slack", hint: "hooks.slack.com" }]);
    expect(settings.body).not.toContain("secret-part");
    const [row] = await t.db.select().from(alertChannels);
    expect(row?.secretEnc).not.toContain("secret-part");

    expect((await call("POST", `/api/monitoring/channels/${id}/test`)).statusCode).toBe(200);
    expect(t.sentTo).toEqual([url]);
    expect(String(t.alerts[0]?.text)).toContain("test alert");
  });

  it("refuses addresses of another service", async () => {
    for (const payload of [
      { type: "webhook", url: "http://plain.example/x" },
      { type: "slack", url: "https://hooks.slack.com.evil.example/x" },
      { type: "discord", url: "https://example.com/api/webhooks/1" },
      { type: "telegram", token: "abc", chat: "1" },
    ]) {
      expect((await call("POST", "/api/monitoring/channels", payload)).statusCode).toBe(400);
    }
  });

  it("writes to Telegram and Discord the way they expect", async () => {
    const token = `123:${"a".repeat(30)}`;
    const telegram = await channel({ type: "telegram", token, chat: "-1001" });
    const discord = await channel({
      type: "discord",
      url: "https://discord.com/api/webhooks/1/abc",
    });
    await call("POST", `/api/monitoring/channels/${telegram}/test`);
    await call("POST", `/api/monitoring/channels/${discord}/test`);
    expect(t.sentTo[0]).toBe(`https://api.telegram.org/bot${token}/sendMessage`);
    expect(t.alerts[0]).toMatchObject({ chat_id: "-1001" });
    expect(t.alerts[1]).toHaveProperty("content");
    expect((await alertSettings()).channels[0]?.hint).toBe("-1001");
  });

  it("says when a test did not arrive", async () => {
    const id = await channel({ type: "webhook", url: "https://broken.example.com/x" });
    const res = await call("POST", `/api/monitoring/channels/${id}/test`);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain("did not arrive");
    expect(res.body).not.toContain("broken");
  });

  it("sends rules of a removed channel to all the others", async () => {
    const [one, two] = [await hook("one"), await hook("two")];
    const { id } = await rule({ kind: "down", channels: [one] });
    await confirm(t);
    expect((await call("DELETE", `/api/monitoring/channels/${one}`)).statusCode).toBe(204);
    const settings = await alertSettings();
    expect(settings.channels.map((c) => c.id)).toEqual([two]);
    expect(settings.rules.find((r) => r.id === id)?.channels).toBeNull();
  });
});

describe("alert rules", () => {
  it("starts with the rules everyone needs", async () => {
    expect((await alertSettings()).rules.map((r) => r.kind).sort()).toEqual([
      "deploy_failed",
      "down",
      "server_disk",
      "server_memory",
    ]);
  });

  it("checks what it is given", async () => {
    for (const payload of [
      { kind: "other" },
      { kind: "server_disk" },
      { kind: "server_disk", threshold: 120 },
      { kind: "app_memory", threshold: 100 },
      { kind: "log_line", text: "" },
    ]) {
      expect((await call("POST", "/api/monitoring/rules", payload)).statusCode).toBe(400);
    }
    const missing = { kind: "down", applicationId: "00000000-0000-4000-8000-000000000000" };
    expect((await call("POST", "/api/monitoring/rules", missing)).statusCode).toBe(404);
  });

  it("only alerts for the project and the channel of the rule", async () => {
    await noDefaults();
    await hook("everyone");
    const shop = await hook("shop");
    const other = (await call("POST", "/api/projects", { name: "Other" })).json().project.id;
    const [app, elsewhere] = [await deployedApp(), await deployedApp("Blog", other)];
    await rule({ kind: "down", projectId, channels: [shop] });
    t.down.add(short(app.id)).add(short(elsewhere.id));
    await t.monitor.tick();
    await t.monitor.tick();
    expect(t.sentTo).toEqual(["https://hooks.example.com/shop"]);
    expect(String(t.alerts[0]?.text)).toContain("Docs is not answering");
  });

  it("stays silent when a rule is switched off, and still records the incident", async () => {
    await hook();
    const app = await deployedApp();
    const down = (await alertSettings()).rules.find((r) => r.kind === "down");
    const res = await call("PUT", `/api/monitoring/rules/${down?.id}`, {
      kind: "down",
      enabled: false,
    });
    expect(res.json().rule.enabled).toBe(false);
    t.down.add(short(app.id));
    await t.monitor.tick();
    await t.monitor.tick();
    expect(t.alerts).toEqual([]);
    expect((await call("GET", "/api/monitoring")).json().incidents).toHaveLength(1);
  });

  it("alerts once when an app uses too much memory for some minutes", async () => {
    await noDefaults();
    await hook();
    const app = await deployedApp();
    const own = await rule({
      kind: "app_memory",
      applicationId: app.id,
      threshold: 100,
      minutes: 3,
    });
    expect(own.projectId).toBe(projectId);
    const start = Date.now();
    const at = (minute: number) => new Date(start + minute * 60_000);
    await t.monitor.tick(at(0));
    expect(t.alerts).toHaveLength(0);
    await t.monitor.tick(at(1));
    await t.monitor.tick(at(2));
    await t.monitor.tick(at(3));
    expect(t.alerts).toHaveLength(1);
    expect(String(t.alerts[0]?.text)).toContain("Docs uses more than 100 MB of memory");

    await t.db.update(metrics).set({ memory: 1 }).where(eq(metrics.target, app.id));
    await call("PUT", `/api/monitoring/rules/${own.id}`, {
      kind: "app_memory",
      applicationId: app.id,
      threshold: 1000,
      minutes: 3,
    });
    await t.monitor.tick(at(4));
    expect(t.alerts.at(-1)).toMatchObject({ state: "resolved" });
  });

  it("closes the incident of a rule that was deleted", async () => {
    await noDefaults();
    const own = await rule({ kind: "server_disk", threshold: 20 });
    await t.monitor.tick();
    const incidents = async () => (await call("GET", "/api/monitoring")).json().incidents;
    expect((await incidents())[0]).toMatchObject({ kind: "server_disk", resolvedAt: null });
    await call("DELETE", `/api/monitoring/rules/${own.id}`);
    await t.monitor.tick();
    expect((await incidents())[0].resolvedAt).not.toBeNull();
  });

  it("alerts about a line in the log, and not again for the next ones", async () => {
    await noDefaults();
    await hook();
    const app = await deployedApp();
    await rule({ kind: "log_line", text: "payment failed" });
    const container = (await t.runtime.containers(app.id))[0]?.id ?? "";
    const lines: string[] = [];
    const write = (text: string) => {
      lines.push(`${new Date().toISOString().replace("Z", "000000Z")} ${text}`);
      t.runtime.output.set(container, lines.join("\n"));
    };
    write("GET / 200");
    await t.monitor.tick();
    expect(t.alerts).toHaveLength(0);
    write("Payment failed for order 12");
    await t.monitor.tick();
    expect(String(t.alerts[0]?.text)).toContain("Payment failed for order 12");
    write("Payment failed for order 13");
    await t.monitor.tick();
    expect(t.alerts).toHaveLength(1);
  });

  it("only sends urgent alerts in quiet hours", async () => {
    await hook();
    const bad = { enabled: true, from: "25:00", to: "07:00", timeZone: "UTC" };
    expect((await call("PUT", "/api/monitoring/quiet", bad)).statusCode).toBe(400);
    const zone = { enabled: true, from: "22:00", to: "07:00", timeZone: "Mars/Base" };
    expect((await call("PUT", "/api/monitoring/quiet", zone)).statusCode).toBe(400);
    const allDay = { enabled: true, from: "00:00", to: "23:59", timeZone: "UTC" };
    await call("PUT", "/api/monitoring/quiet", allDay);
    expect((await alertSettings()).quiet).toEqual(allDay);
    t.server.memory = 0.99;
    t.server.disk = 0.99;
    await t.monitor.tick(new Date("2026-06-01T12:00:00Z"));
    expect(t.alerts.map((a) => a.event)).toEqual(["server_disk"]);
  });

  it("knows the hours in the time zone that was picked", () => {
    const night = { enabled: true, from: "22:00", to: "07:00", timeZone: "Africa/Maputo" };
    expect(isQuiet(night, new Date("2026-06-01T20:30:00Z"))).toBe(true); // 22:30 in Maputo
    expect(isQuiet(night, new Date("2026-06-01T04:59:00Z"))).toBe(true);
    expect(isQuiet(night, new Date("2026-06-01T05:00:00Z"))).toBe(false);
    expect(isQuiet({ ...night, enabled: false }, new Date("2026-06-01T20:30:00Z"))).toBe(false);
  });
});

describe("uptime", () => {
  it("counts checks per day and shows 30 days", async () => {
    const app = await deployedApp();
    await t.monitor.tick();
    t.down.add(short(app.id));
    await t.monitor.tick();
    const day = dayOf(new Date(Date.now() - 3 * 86_400_000));
    await t.db.insert(uptimeDays).values({ day, target: app.id, total: 8, failed: 0, msSum: 240 });

    const [own] = (await uptime()).apps;
    expect(own).toMatchObject({ name: "Docs", healthPath: "/", uptime: 90, responseMs: 28 });
    expect(own?.days).toHaveLength(30);
    expect(own?.days.at(-1)?.up).toBe(0.5);
    expect(own?.days.at(-4)).toEqual({ day, up: 1 });
    expect(own?.days[0]?.up).toBeNull();
  });

  it("asks for the health page of the app", async () => {
    const app = await deployedApp();
    const patch = (healthPath: string) =>
      call("PATCH", `/api/applications/${app.id}`, { healthPath });
    expect((await patch("//evil.example")).statusCode).toBe(400);
    expect((await patch("health")).statusCode).toBe(400);
    expect((await patch("/health?full=1")).statusCode).toBe(200);
    t.down.add("/health?full=1");
    await t.monitor.tick();
    expect((await uptime()).apps[0]).toMatchObject({ healthPath: "/health?full=1", uptime: 0 });
  });

  it("checks other addresses as often as asked, and alerts about them", async () => {
    await hook();
    const bad = await call("POST", "/api/monitoring/addresses", { url: "ftp://example.com" });
    expect(bad.statusCode).toBe(400);
    const url = "https://partner.example.com/api";
    const created = await call("POST", "/api/monitoring/addresses", {
      url,
      everyMinutes: 5,
      projectId,
    });
    expect(created.statusCode).toBe(201);
    t.down.add("partner.example.com");
    const start = Date.now();
    for (const minute of [0, 1, 5]) await t.monitor.tick(new Date(start + minute * 60_000));
    expect((await uptime(`?project=${projectId}`)).addresses[0]).toMatchObject({
      url,
      everyMinutes: 5,
      uptime: 0,
    });
    expect(String(t.alerts.at(-1)?.text)).toContain("partner.example.com/api is not answering");

    const { id } = created.json();
    expect((await call("DELETE", `/api/monitoring/addresses/${id}`)).statusCode).toBe(204);
    await t.monitor.tick(new Date(start + 600_000));
    expect((await uptime()).addresses).toEqual([]);
    const { incidents } = (await call("GET", "/api/monitoring")).json();
    expect(incidents[0].resolvedAt).not.toBeNull();
  });

  it("shows how long certificates are valid", async () => {
    const app = await deployedApp();
    for (const hostname of ["docs.example.com", "new.example.com"]) {
      const res = await call("POST", `/api/applications/${app.id}/domains`, { hostname });
      expect(res.statusCode).toBe(201);
    }
    const { certificates } = (await call("GET", "/api/monitoring/certificates")).json();
    expect(certificates).toEqual([
      { hostname: "docs.example.com", applicationId: app.id, daysLeft: 41, error: null },
      {
        hostname: "new.example.com",
        applicationId: app.id,
        daysLeft: null,
        error: "No valid certificate yet",
      },
    ]);
  });
});
