import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { domains } from "@nocap/db";
import { eq } from "drizzle-orm";
import { pointing } from "../src/dns";
import { checkEvery } from "../src/domains";
import { readVisit } from "../src/traffic";
import { admin, confirm, createTestApp, sessionCookie, type TestContext } from "./helpers";

const IP = "203.0.113.10";
let t: TestContext;
let cookie: string;
beforeEach(async () => {
  t = await createTestApp({ NOCAP_SERVER_IP: IP });
  const res = await t.app.inject({ method: "POST", url: "/api/setup", payload: admin });
  cookie = sessionCookie(res.headers["set-cookie"]);
});
afterEach(() => t.close());

function call(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) {
  return t.app.inject({ method, url, payload, headers: { cookie } });
}

interface Routes {
  http: {
    routers?: Record<
      string,
      { rule: string; service: string; tls: object; middlewares?: string[] }
    >;
    services?: Record<string, { loadBalancer: { servers: Array<{ url: string }> } }>;
    middlewares: Record<string, { redirectRegex?: { regex: string; replacement: string } }>;
  };
}
const routes = async () =>
  (JSON.parse(await readFile(join(t.dataDir, "routes", "apps.yml"), "utf8")) as Routes).http;
const router = async (hostname: string) => {
  const found = Object.entries((await routes()).routers ?? {}).find(
    ([, r]) => r.rule === `Host(\`${hostname}\`)`,
  );
  return found && { name: found[0], ...found[1] };
};

async function runningApp(port = 3000): Promise<string> {
  const project = (await call("POST", "/api/projects", { name: "Shop" })).json().project;
  const input = { source: "image", name: "Web", image: "nginx:alpine", port };
  const app = (await call("POST", `/api/projects/${project.id}/applications`, input)).json();
  await redeploy(app.application.id);
  return app.application.id;
}
async function redeploy(id: string) {
  await call("POST", `/api/applications/${id}/deploy`);
  await t.deployer.idle();
}
const add = async (app: string, hostname: string, www = false) =>
  (await call("POST", `/api/applications/${app}/domains`, { hostname, www })).json().domain;

describe("routes", () => {
  it("apply right away when a domain is added or removed", async () => {
    const app = await runningApp(8080);
    const domain = await add(app, "shop.example.com");
    const live = t.runtime.containerList[0];
    const added = await router("shop.example.com");
    expect(added).toMatchObject({ tls: { certResolver: "letsencrypt" } });
    const { services } = await routes();
    expect(services?.[added?.service ?? ""]?.loadBalancer.servers).toEqual([
      {
        url: `http://nocap-${app.slice(0, 8)}-${live?.deploymentId.slice(0, 8)}:8080`,
      },
    ]);

    await call("DELETE", `/api/domains/${domain.id}`);
    const left = await routes();
    expect(left.routers).toBeUndefined();
    // Traefik ignores an empty file, so something must stay.
    expect(Object.keys(left.middlewares)).toHaveLength(1);
  });

  it("move to a new version, with the port it was deployed with", async () => {
    const app = await runningApp(8080);
    await add(app, "shop.example.com");
    const url = async () => Object.values((await routes()).services ?? {})[0]?.loadBalancer.servers;
    const before = await url();
    await call("PATCH", `/api/applications/${app}`, { port: 9090 });
    await add(app, "other.example.com");
    expect(await url()).toEqual(before);

    await redeploy(app);
    const [after] = (await url()) ?? [];
    expect(after?.url).toMatch(/:9090$/);
    expect(after?.url).toContain(t.runtime.containerList[0]?.deploymentId.slice(0, 8));

    // A version that does not start changes nothing.
    t.runtime.crashOnStart = true;
    await redeploy(app);
    expect(await url()).toEqual([after]);
  });

  it("go away with the app", async () => {
    const app = await runningApp();
    await add(app, "shop.example.com");
    await confirm(t);
    await call("DELETE", `/api/applications/${app}`);
    expect((await routes()).routers).toBeUndefined();
  });

  it("count visits to the app, and not its redirects", async () => {
    const app = await runningApp();
    await add(app, "example.com", true);
    const read = async (hostname: string) =>
      readVisit(
        `2026-12-14T10:00:00.000Z ${JSON.stringify({
          RouterName: `${(await router(hostname))?.name}@file`,
          RequestMethod: "GET",
          RequestPath: "/",
          RequestHost: hostname,
          DownstreamStatus: 200,
          Duration: 1000,
        })}`,
      );
    expect(await read("example.com")).not.toBeNull();
    expect(await read("www.example.com")).toBeNull();
  });
});

describe("where a domain points", () => {
  it("waits for DNS before it asks for a certificate", async () => {
    t.dns.set("shop.example.com", { v4: ["198.51.100.7"], v6: [] });
    const app = await runningApp();
    const domain = await add(app, "shop.example.com");
    expect(domain).toMatchObject({ pointsHere: false, pointsTo: "198.51.100.7" });
    expect((await router("shop.example.com"))?.tls).toEqual({});
    const projects = (await call("GET", "/api/projects")).json().projects;
    expect(projects[0]).toMatchObject({ waitingDomains: 1, applicationCount: 1 });

    t.dns.set("shop.example.com", { v4: [IP], v6: [] });
    const checked = (await call("POST", `/api/domains/${domain.id}/check`)).json().domain;
    expect(checked).toMatchObject({ pointsHere: true, pointsTo: null, hasCertificate: true });
    expect((await router("shop.example.com"))?.tls).toEqual({ certResolver: "letsencrypt" });
  });

  it("finds out by itself, and keeps what it knew when DNS does not answer", async () => {
    t.dns.set("shop.example.com", { v4: [], v6: [] });
    const app = await runningApp();
    const { id } = await add(app, "shop.example.com");
    const row = async () => (await t.db.select().from(domains).where(eq(domains.id, id)))[0];
    expect(await row()).toMatchObject({ pointsHere: false, pointsTo: null });
    t.dns.delete("shop.example.com");
    await t.domains.tick(new Date(Date.now() + 60_000));
    expect(await row()).toMatchObject({ pointsHere: true });

    t.dns.set("shop.example.com", null);
    await t.domains.tick(new Date(Date.now() + 3 * 3_600_000));
    expect(await row()).toMatchObject({ pointsHere: true });
    const found = await row();
    expect(found && checkEvery(found, Date.now())).toBe(3_600_000);
  });

  it("tries a missing certificate again, but not all the time", async () => {
    const app = await runningApp();
    await add(app, "new.example.com");
    const attempt = async () => JSON.stringify((await routes()).middlewares["nocap-attempt"]);
    const first = await attempt();
    await t.domains.tick(new Date(Date.now() + 5 * 60_000));
    expect(await attempt()).toBe(first);
    await t.domains.tick(new Date(Date.now() + 21 * 60_000));
    expect(await attempt()).not.toBe(first);
  });

  it("reads the answers of DNS", () => {
    const at = (v4: string[], v6: string[] = [], ip: string | null = IP) =>
      pointing({ v4, v6 }, ip);
    expect(at([IP])).toEqual({ here: true, elsewhere: null, ipv6: null });
    expect(at([])).toEqual({ here: false, elsewhere: null, ipv6: null });
    // One right and one wrong address: some visitors still go to the old host.
    expect(at([IP, "198.51.100.7"])).toMatchObject({ here: false, elsewhere: "198.51.100.7" });
    expect(at([IP], ["2001:db8::1"])).toMatchObject({ here: true, ipv6: "2001:db8::1" });
    // Cloudflare's proxy hides the real address.
    expect(at(["104.21.5.5"])).toMatchObject({ here: true });
    expect(at(["198.51.100.7"], [], null)).toMatchObject({ here: true });
    expect(at([], ["2001:db8::1"], "2001:db8::1")).toMatchObject({ here: true });
  });
});

describe("redirects between domains", () => {
  it("adds www and keeps the path", async () => {
    const app = await runningApp();
    await add(app, "example.com", true);
    const www = await router("www.example.com");
    const rule = (await routes()).middlewares[www?.middlewares?.[0] ?? ""]?.redirectRegex;
    const to = (url: string) =>
      url.replace(new RegExp(rule?.regex ?? "x^"), rule?.replacement.replace("${1}", "$1") ?? "");
    expect(to("https://www.example.com/a?b=c")).toBe("https://example.com/a?b=c");
    expect(to("https://www.example.com")).toBe("https://example.com");
    expect((await router("example.com"))?.middlewares).toBeUndefined();
  });

  it("refuses circles and unknown domains, and opens the app when its target goes", async () => {
    const app = await runningApp();
    const main = await add(app, "example.com", true);
    const list = async () =>
      (await call("GET", `/api/applications/${app}/domains`)).json().domains as Array<{
        id: string;
        hostname: string;
        redirectTo: string | null;
      }>;
    const www = (await list()).find((d) => d.hostname === "www.example.com");
    const patch = (id: string, redirectTo: string | null) =>
      call("PATCH", `/api/domains/${id}`, { redirectTo });
    expect((await patch(main.id, "www.example.com")).statusCode).toBe(400);
    expect((await patch(main.id, "evil.example.org")).statusCode).toBe(400);
    expect((await patch(main.id, "example.com")).statusCode).toBe(400);
    expect((await patch(www?.id ?? "", null)).json().domain.redirectTo).toBeNull();
    expect((await patch(www?.id ?? "", "example.com")).statusCode).toBe(200);

    await call("DELETE", `/api/domains/${main.id}`);
    expect(await list()).toMatchObject([{ hostname: "www.example.com", redirectTo: null }]);
  });

  it("says which name is taken", async () => {
    const app = await runningApp();
    await add(app, "www.example.com");
    const body = { hostname: "example.com", www: true };
    const res = await call("POST", `/api/applications/${app}/domains`, body);
    expect(res.statusCode).toBe(400);
    expect(res.json().fields.hostname).toBe("www.example.com is already used by an app");
  });
});
