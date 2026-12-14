import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { trafficCounts, trafficSlots } from "@nocap/db";
import type { AlertSettings, Application, TrafficReport } from "@nocap/shared";
import { short } from "../src/runtime";
import { noSums, pathPattern, readVisit, slowest } from "../src/traffic";
import { admin, createTestApp, sessionCookie, type TestContext } from "./helpers";

/** A line as `docker logs --timestamps` shows it. */
const line = (at: number, appId: string, entry: Record<string, unknown> = {}) =>
  `${new Date(at).toISOString().replace("Z", "000000Z")} ${JSON.stringify({
    DownstreamStatus: 200,
    Duration: 42_000_000,
    RequestHost: "shop.example.com",
    RequestMethod: "GET",
    RequestPath: "/",
    RouterName: `nocap-${short(appId)}@docker`,
    "downstream_Content-Type": "text/html; charset=utf-8",
    "request_User-Agent": "Mozilla/5.0",
    level: "info",
    ...entry,
  })}`;

describe("reading Traefik's log", () => {
  const APP = "1a2b3c4d-0000-4000-8000-000000000000";
  const read = (entry: Record<string, unknown>) => readVisit(line(1e12, APP, entry));

  it("reads a page view", () => {
    expect(read({ RequestPath: "/orders/1042?token=x" })).toMatchObject({
      at: 1e12,
      router: "nocap-1a2b3c4d",
      error: false,
      ms: 42,
      path: "/orders/:id",
      page: "shop.example.com/orders/1042",
      source: "",
    });
  });

  it("ignores everything that is not a request to an app", () => {
    expect(readVisit("2026-12-14T10:00:00.000000000Z ERR could not get a certificate")).toBeNull();
    expect(readVisit("2026-12-14T10:00:00.000000000Z {broken")).toBeNull();
    expect(read({ RouterName: "nocap@docker" })).toBeNull();
    expect(read({ RouterName: undefined })).toBeNull();
  });

  it("counts as a view only what a person opened", () => {
    expect(read({ RequestMethod: "POST" })?.page).toBeNull();
    expect(read({ "downstream_Content-Type": "application/json" })?.page).toBeNull();
    expect(read({ "request_User-Agent": "Googlebot/2.1" })?.page).toBeNull();
    expect(read({ DownstreamStatus: 404 })).toMatchObject({ page: null, path: null });
    expect(read({ RequestPath: "/assets/app.js" })?.path).toBeNull();
  });

  it("knows where people come from, and not from one page to the next", () => {
    const from = (url: string) => read({ request_Referer: url })?.source;
    expect(from("https://www.google.com/")).toBe("google.com");
    expect(from("https://shop.example.com/cart")).toBeNull();
    expect(from("not an address")).toBe("");
  });

  it("does not time connections that stay open", () => {
    expect(read({ DownstreamStatus: 101 })?.ms).toBeNull();
    expect(read({ "downstream_Content-Type": "text/event-stream" })?.ms).toBeNull();
    expect(read({ DownstreamStatus: 502 })).toMatchObject({ error: true, path: "/" });
  });

  it("takes ids out of addresses", () => {
    expect(pathPattern(`/users/${APP}/edit`)).toBe("/users/:id/edit");
    expect(pathPattern("/blog/how-we-moved-our-servers")).toBe("/blog/how-we-moved-our-servers");
    expect(pathPattern("/v2/items")).toBe("/v2/items");
  });

  it("finds the time of the slowest 5%", () => {
    expect(slowest(noSums().buckets)).toBeNull();
    const buckets = noSums().buckets;
    buckets[0] = 90; // Up to 5 ms.
    buckets[9] = 10; // 100 to 150 ms.
    expect(slowest(buckets)).toBe(125);
    const endless = noSums().buckets;
    endless[endless.length - 1] = 1;
    expect(slowest(endless)).toBe(10_000);
  });
});

describe("traffic", () => {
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

  const call = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    t.app.inject({ method, url, payload, headers: { cookie } });
  const newApp = async (name: string): Promise<Application> =>
    (
      await call("POST", `/api/projects/${projectId}/applications`, {
        ...{ source: "image", image: "nginx:alpine", name },
      })
    ).json().application;
  const report = async (query = ""): Promise<TrafficReport> =>
    (await call("GET", `/api/monitoring/traffic${query}`)).json();
  /** The start of the last whole minute. */
  const minute = () => Math.floor(Date.now() / 60_000) * 60_000 - 60_000;

  it("adds up requests once, also over several rounds", async () => {
    const app = await newApp("Web");
    const at = minute();
    t.runtime.requests.push(
      line(at + 1000, app.id),
      line(at + 2000, app.id, { DownstreamStatus: 500, RequestPath: "/checkout" }),
      line(at + 2500, "99999999-dead"),
    );
    await t.monitor.tick();
    await t.monitor.tick();
    t.runtime.requests.push(line(at + 3000, app.id, { request_Referer: "https://google.com/" }));
    await t.monitor.tick();

    const data = await report();
    expect(data.points).toHaveLength(60);
    expect(data.points.at(-1)).toMatchObject({ t: at, requests: 3 });
    expect(data.points.at(-1)?.errors).toBeCloseTo(33.3, 1);
    expect(data.requests).toBeCloseTo(3 / 60);
    expect(data.addresses).toHaveLength(2);
    expect(data.addresses).toContainEqual(
      expect.objectContaining({ path: "/checkout", app: "Web", requests: 1, errors: 100 }),
    );
    expect(data.pages).toEqual([{ name: "shop.example.com/", views: 2 }]);
    expect(data.sources).toHaveLength(2);
    expect(data.sources).toContainEqual({ name: "google.com", views: 1 });

    const rows = await t.db.select().from(trafficSlots).where(eq(trafficSlots.step, 60));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.buckets.reduce((sum, n) => sum + n, 0)).toBe(3);
  });

  it("filters by project and app", async () => {
    const [web, api] = [await newApp("Web"), await newApp("API")];
    const at = minute();
    t.runtime.requests.push(line(at, web.id), line(at + 1, api.id), line(at + 2, api.id));
    await t.monitor.tick();
    expect((await report(`?project=${projectId}`)).points.at(-1)?.requests).toBe(3);
    const one = await report(`?project=${projectId}&app=${api.id}`);
    expect(one.points.at(-1)?.requests).toBe(2);
    expect(one.apps.map((a) => a.name).sort()).toEqual(["API", "Web"]);
    const other = await report("?project=00000000-0000-4000-8000-000000000000");
    expect(other).toMatchObject({ apps: [], addresses: [], requests: 0, slowest: null });
    expect((await call("GET", "/api/monitoring/traffic?app=x")).statusCode).toBe(404);
  });

  it("keeps a limited number of addresses, and all of the totals", async () => {
    const app = await newApp("Web");
    const at = minute();
    for (let i = 0; i < 400; i += 1) {
      t.runtime.requests.push(
        line(at + i, app.id, { RequestPath: `/word-${"x".repeat(i % 50)}${i}` }),
      );
    }
    await t.monitor.tick();
    const rows = await t.db.select().from(trafficCounts).where(eq(trafficCounts.kind, "page"));
    expect(rows).toHaveLength(300);
    expect((await report()).points.at(-1)?.requests).toBe(400);
  });

  it("goes on with the rest when Traefik's log cannot be read", async () => {
    t.runtime.proxyLogs = async () => {
      throw new Error("No such container");
    };
    t.server.disk = 0.97;
    await t.monitor.tick();
    expect((await call("GET", "/api/monitoring")).json().incidents).toHaveLength(1);
    expect((await report()).requests).toBe(0);
  });

  it("opens an incident for errors and for slow answers, and closes it", async () => {
    const app = await newApp("Web");
    const settings = (await call("GET", "/api/monitoring/alerts")).json() as AlertSettings;
    expect(settings.rules.length).toBeGreaterThan(0);
    const limits = { applicationId: app.id, minutes: 5 };
    for (const rule of [
      { kind: "app_errors", threshold: 5 },
      { kind: "app_slow", threshold: 1000 },
    ]) {
      const res = await call("POST", "/api/monitoring/rules", { ...rule, ...limits });
      expect(res.statusCode).toBe(201);
    }
    const open = async () =>
      ((await call("GET", "/api/monitoring")).json().incidents as Array<Record<string, unknown>>)
        .filter((i) => !i.resolvedAt)
        .map((i) => i.title)
        .sort();

    const now = Date.now();
    const bad = { DownstreamStatus: 500, Duration: 2_500_000_000 };
    for (let i = 0; i < 9; i += 1) t.runtime.requests.push(line(now - 9000 + i, app.id, bad));
    await t.monitor.tick(new Date(now));
    // Nine requests are too few to say anything.
    expect(await open()).toEqual([]);

    t.runtime.requests.push(line(now - 5000, app.id, bad));
    await t.monitor.tick(new Date(now));
    expect(await open()).toEqual(["More than 5% of requests to Web fail", "Web is slow"]);

    await t.monitor.tick(new Date(now + 10 * 60_000));
    expect(await open()).toEqual([]);
  });

  it("deletes what is old", async () => {
    const app = await newApp("Web");
    const row = { applicationId: app.id, ...noSums(), requests: 1 };
    const old = new Date(Date.now() - 3 * 3_600_000);
    await t.db.insert(trafficSlots).values([
      { ...row, step: 60, at: old },
      { ...row, step: 900, at: old },
    ]);
    await t.monitor.tick();
    expect((await t.db.select().from(trafficSlots)).map((r) => r.step)).toEqual([900]);
  });
});
