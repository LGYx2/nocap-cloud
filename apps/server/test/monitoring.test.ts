import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  stackFromImage,
  type Application,
  type MonitoringOverview,
  type ServiceLogs,
} from "@nocap/shared";
import { detectStack } from "../src/detect";
import { inOrder, lineReader, short } from "../src/runtime";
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

async function deployedApp(): Promise<Application> {
  const app = (
    await call("POST", `/api/projects/${projectId}/applications`, {
      source: "image",
      name: "Docs",
      image: "nginx:alpine",
    })
  ).json().application;
  await call("POST", `/api/applications/${app.id}/deploy`);
  await t.deployer.idle();
  return app;
}

const overview = async (): Promise<MonitoringOverview> =>
  (await call("GET", "/api/monitoring")).json();

describe("monitoring", () => {
  it("records CPU and memory for the server, apps and databases", async () => {
    const app = await deployedApp();
    const created = await call("POST", `/api/projects/${projectId}/databases`, {
      name: "Main",
      engine: "postgres",
    });
    await t.databases.idle();
    await t.monitor.tick();

    const data = await overview();
    expect(data.server.points).toHaveLength(1);
    expect(data.server.points[0]).toMatchObject({ cpu: 25, memory: 3.2e9 });
    const service = data.services.find((s) => s.id === app.id);
    expect(service).toMatchObject({
      kind: "app",
      stack: "nginx",
      cpu: 2.5,
      memory: 128 * 1024 * 1024,
      uptime: 100,
      responseMs: 12,
    });
    expect(data.services.find((s) => s.id === created.json().database.id)).toMatchObject({
      kind: "database",
      engine: "postgres",
      cpu: 1.5,
    });

    const series = (await call("GET", `/api/monitoring/services/${app.id}?range=24h`)).json();
    expect(series.points).toHaveLength(1);
    expect(series.checks[0]).toMatchObject({ up: 1, ms: 12 });
    expect(series.uptime).toBe(100);
  });

  it("opens an incident after two failed checks and resolves it when the app answers", async () => {
    const app = await deployedApp();
    await confirm(t);
    await call("PUT", "/api/monitoring/alerts", { webhookUrl: "https://hooks.example.com/T1/abc" });
    t.down.add(short(app.id));

    await t.monitor.tick();
    expect((await overview()).incidents).toHaveLength(0);
    await t.monitor.tick();
    let data = await overview();
    expect(data.incidents[0]).toMatchObject({
      kind: "app_down",
      targetId: app.id,
      title: "Docs is not answering",
      resolvedAt: null,
    });
    expect(t.alerts.at(-1)).toMatchObject({ state: "open", event: "app_down" });
    expect((await call("GET", "/api/overview")).json().counts.incidents).toBe(1);

    await t.monitor.tick();
    expect(t.alerts).toHaveLength(1); // no second alert for the same incident

    t.down.clear();
    await t.monitor.tick();
    data = await overview();
    expect(data.incidents[0]?.resolvedAt).not.toBeNull();
    expect(t.alerts.at(-1)).toMatchObject({ state: "resolved" });
    expect(String(t.alerts.at(-1)?.text)).toContain("Docs is answering again");
  });

  it("does not check apps that were stopped, and closes their incident", async () => {
    const app = await deployedApp();
    t.down.add(short(app.id));
    await t.monitor.tick();
    await t.monitor.tick();
    await call("POST", `/api/applications/${app.id}/actions/stop`);
    await t.monitor.tick();
    expect((await overview()).incidents[0]?.resolvedAt).not.toBeNull();
  });

  it("records failed deployments and a full disk", async () => {
    const app = (
      await call("POST", `/api/projects/${projectId}/applications`, {
        source: "git",
        name: "Storefront",
        repoUrl: "https://github.com/acme/storefront.git",
      })
    ).json().application;
    t.runtime.failBuild = true;
    await call("POST", `/api/applications/${app.id}/deploy`);
    await t.deployer.idle();
    t.server.disk = 0.95;
    await t.monitor.tick();

    const kinds = (await overview()).incidents.map((i) => i.kind).sort();
    expect(kinds).toEqual(["deploy_failed", "server_disk"]);
    await t.monitor.tick();
    expect((await overview()).incidents).toHaveLength(2); // neither is recorded twice

    t.server.disk = 0.5;
    await t.monitor.tick();
    const disk = (await overview()).incidents.find((i) => i.kind === "server_disk");
    expect(disk?.resolvedAt).not.toBeNull();
  });

  it("stores the alert webhook encrypted and never returns the address", async () => {
    const bad = await call("PUT", "/api/monitoring/alerts", { webhookUrl: "http://plain.example" });
    expect(bad.statusCode).toBe(400);
    expect((await call("POST", "/api/monitoring/alerts/test")).statusCode).toBe(409);

    await confirm(t);
    const saved = await call("PUT", "/api/monitoring/alerts", {
      webhookUrl: "https://hooks.example.com/services/T1/secret-part",
    });
    expect(saved.json().alerts).toEqual({ webhookHost: "hooks.example.com" });
    expect(saved.body).not.toContain("secret-part");

    expect((await call("POST", "/api/monitoring/alerts/test")).statusCode).toBe(200);
    expect(String(t.alerts[0]?.content)).toContain("test alert");

    await confirm(t);
    await call("PUT", "/api/monitoring/alerts", { webhookUrl: "" });
    expect((await call("GET", "/api/monitoring/alerts")).json().alerts.webhookHost).toBeNull();
  });

  it("needs a session", async () => {
    expect((await t.app.inject({ method: "GET", url: "/api/monitoring" })).statusCode).toBe(401);
  });
});

describe("stack detection", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "nocap-detect-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const file = (name: string, text: string) => writeFile(join(dir, name), text);

  it("reads frameworks from the usual project files", async () => {
    await file("package.json", JSON.stringify({ dependencies: { next: "15", react: "19" } }));
    expect(await detectStack(dir, "Dockerfile")).toBe("nextjs");
    await file("package.json", JSON.stringify({ dependencies: { fastify: "5" } }));
    expect(await detectStack(dir, "Dockerfile")).toBe("node");
  });

  it("recognises Python, Java and plain Dockerfiles", async () => {
    await file("requirements.txt", "fastapi==0.115\nuvicorn");
    expect(await detectStack(dir, "Dockerfile")).toBe("fastapi");
    await rm(join(dir, "requirements.txt"));
    await file("pom.xml", "<artifactId>spring-boot-starter-web</artifactId>");
    expect(await detectStack(dir, "Dockerfile")).toBe("spring");
    await rm(join(dir, "pom.xml"));
    await file("Dockerfile", "FROM golang:1.23 AS build\nFROM nginx:alpine\nCOPY . .");
    expect(await detectStack(dir, "Dockerfile")).toBe("nginx");
    await file("Dockerfile", "FROM scratch");
    expect(await detectStack(dir, "Dockerfile")).toBeNull();
  });

  it("reads the stack of ready-made images from their name", () => {
    expect(stackFromImage("grafana/grafana:11.3.0")).toBe("grafana");
    expect(stackFromImage("ghcr.io/acme/node-api:1")).toBe("node");
    expect(stackFromImage("registry.example.com/team/backend@sha256:abc")).toBe("docker");
  });
});

describe("logs of every service", () => {
  const logs = async (query = ""): Promise<ServiceLogs> =>
    (await call("GET", `/api/monitoring/logs${query}`)).json();

  async function appAndDatabase() {
    const app = await deployedApp();
    const database = (
      await call("POST", `/api/projects/${projectId}/databases`, {
        name: "Main",
        engine: "postgres",
      })
    ).json().database;
    await t.databases.idle();
    const appContainer = (await t.runtime.containers(app.id))[0]?.id ?? "";
    const dbContainer = (await t.runtime.databaseContainer(database.id))?.id ?? "";
    return { app, database, appContainer, dbContainer };
  }

  it("puts the lines of apps and databases in one list, by time", async () => {
    const { app, database, appContainer, dbContainer } = await appAndDatabase();
    t.runtime.output.set(
      appContainer,
      "2026-01-31T10:00:00.100000000Z GET / 200\n2026-01-31T10:00:02.000000000Z GET /a 404",
    );
    t.runtime.output.set(dbContainer, "2026-01-31T10:00:01.000000000Z LOG: ready\nno time here");

    const data = await logs("?range=1h");
    expect(data.lines.map((l) => [l.service, l.text])).toEqual([
      [app.id, "GET / 200"],
      [database.id, "LOG: ready"],
      [app.id, "GET /a 404"],
    ]);
    expect(data).toMatchObject({ range: "1h", cut: false, unread: [] });
    expect(t.runtime.calls).toContain(`logs ${appContainer} 1h`);
  });

  it("keeps to one project or one service, and to the ranges it knows", async () => {
    const { app, database, appContainer } = await appAndDatabase();
    t.runtime.output.set(appContainer, "2026-01-31T10:00:00.100000000Z hello");
    const other = (await call("POST", "/api/projects", { name: "Other" })).json().project.id;

    expect((await logs(`?project=${other}`)).services).toEqual([]);
    const one = await logs(`?project=${projectId}&service=${database.id}&range=9y`);
    expect(one.services.map((s) => s.id)).toEqual([app.id, database.id]);
    expect(one).toMatchObject({ range: "15m", lines: [] });
  });

  it("names the services it could not read and still shows the others", async () => {
    const { appContainer, dbContainer } = await appAndDatabase();
    t.runtime.output.set(appContainer, new Error("Docker is not reachable"));
    t.runtime.output.set(dbContainer, "2026-01-31T10:00:00.000000000Z ready");
    const data = await logs();
    expect(data.unread).toEqual(["Docs"]);
    expect(data.lines).toHaveLength(1);
  });

  it("says when older lines were left out", async () => {
    const { appContainer } = await appAndDatabase();
    t.runtime.output.set(
      appContainer,
      Array.from(
        { length: 1000 },
        (_, i) => `2026-01-31T10:00:00.${String(i).padStart(9, "0")}Z x`,
      ).join("\n"),
    );
    expect((await logs()).cut).toBe(true);
  });

  it("needs a sign-in", async () => {
    const res = await t.app.inject({ method: "GET", url: "/api/monitoring/logs" });
    expect(res.statusCode).toBe(401);
  });

  it("keeps a line whole when it arrives in two pieces", () => {
    const lines: string[] = [];
    const reader = lineReader((line) => lines.push(line));
    for (const piece of ["one\ntw", "o\r\n\nthr", "ee"]) reader.write(piece);
    expect(lines).toEqual(["one", "two"]);
    reader.end();
    expect(lines).toEqual(["one", "two", "three"]);
  });

  it("puts output and errors back in the order they were written", () => {
    expect(
      inOrder(["2026-01-31T10:00:02Z b", "2026-01-31T10:00:01Z a", "2026-01-31T10:00:02Z c"]),
    ).toEqual(["2026-01-31T10:00:01Z a", "2026-01-31T10:00:02Z b", "2026-01-31T10:00:02Z c"]);
  });
});
