import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { connect, createServer as createTcpServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answerOnlyOnOwnNetwork } from "../src/own-network";
import { DockerCliRuntime, envFlags, forContainer, projectNetwork } from "../src/runtime";
import { admin, confirm, createTestApp, sessionCookie, type TestContext } from "./helpers";

let t: TestContext;
let cookie: string;

async function start(env: Record<string, string> = {}) {
  t = await createTestApp(env);
  const res = await t.app.inject({ method: "POST", url: "/api/setup", payload: admin });
  cookie = sessionCookie(res.headers["set-cookie"]);
}
const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
  t.app.inject({ method, url, payload, headers: { cookie } });

async function projectWithApp(name: string) {
  const project = (await call("POST", "/api/projects", { name })).json().project;
  const created = await call("POST", `/api/projects/${project.id}/applications`, {
    source: "image",
    name: "Web",
    image: "nginx:alpine",
  });
  return { project, app: created.json().application };
}

async function deploy(appId: string) {
  expect((await call("POST", `/api/applications/${appId}/deploy`)).statusCode).toBe(202);
  await t.deployer.idle();
}

describe("project networks and limits", () => {
  beforeEach(() => start());
  afterEach(() => t.close());

  it("runs apps and databases on their project's own network", async () => {
    const one = await projectWithApp("One");
    const two = await projectWithApp("Two");
    await deploy(one.app.id);
    await deploy(two.app.id);
    const db = { name: "Main", engine: "postgres" };
    await call("POST", `/api/projects/${one.project.id}/databases`, db);
    await t.databases.idle();

    const network = projectNetwork(one.project.id);
    expect(t.runtime.runs.map((r) => r.network)).toEqual([network, projectNetwork(two.project.id)]);
    expect(t.runtime.databaseList[0]?.options.network).toBe(network);
    expect(t.runtime.networks.size).toBe(2);

    await confirm(t);
    expect((await call("DELETE", `/api/projects/${one.project.id}`)).statusCode).toBe(204);
    expect([...t.runtime.networks]).toEqual([projectNetwork(two.project.id)]);
  });

  it("keeps and applies memory and CPU limits, and null removes them", async () => {
    const { app } = await projectWithApp("One");
    const url = `/api/applications/${app.id}`;
    const saved = await call("PATCH", url, { memoryMb: 256, cpus: 0.5 });
    expect(saved.json().application).toMatchObject({ memoryMb: 256, cpus: 0.5 });
    await deploy(app.id);
    expect(t.runtime.runs[0]).toMatchObject({ memoryMb: 256, cpus: 0.5 });

    expect((await call("PATCH", url, { memoryMb: 1 })).json().fields.memoryMb).toContain("16");
    const cleared = await call("PATCH", url, { memoryMb: null, cpus: null });
    expect(cleared.json().application).toMatchObject({ memoryMb: null, cpus: null });
  });
});

describe("a private panel", () => {
  afterEach(() => t.close());
  const manifest = () =>
    call("POST", "/api/git-providers/github/manifest", { panelUrl: "http://10.86.0.1:3000" });

  it("says what to run when GitHub could not deliver pushes", async () => {
    await start({ NOCAP_ACCESS: "vpn" });
    const res = await manifest();
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("nocap webhooks auto");
    const { settings } = (await call("GET", "/api/settings")).json();
    expect(settings).toMatchObject({ access: "vpn", hooksUrl: null });
  });

  it("sends webhooks to their own address, and you back to the private one", async () => {
    await start({ NOCAP_ACCESS: "vpn", NOCAP_HOOKS_DOMAIN: "hooks.example.com" });
    const sent = JSON.parse((await manifest()).json().manifest);
    expect(sent.hook_attributes.url).toMatch(/^https:\/\/hooks\.example\.com\/api\/webhooks\//);
    expect(sent.redirect_url).toMatch(/^http:\/\/10\.86\.0\.1:3000\//);

    const { app } = await projectWithApp("One");
    const taken = await call("POST", `/api/applications/${app.id}/domains`, {
      hostname: "hooks.example.com",
    });
    expect(taken.statusCode).toBe(400);
  });
});

describe("answering only on the panel's own network", () => {
  const servers: Server[] = [];
  const listen = (server: Server) =>
    new Promise<number>((done) => {
      servers.push(server);
      server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port));
    });
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
  });

  async function panel() {
    const database = await listen(createTcpServer((socket) => socket.on("error", () => {}).end()));
    const server = createServer((_req, res) => {
      res.setHeader("connection", "close").end("panel");
    });
    await answerOnlyOnOwnNetwork(server, `postgres://u:p@127.0.0.1:${database}/nocap`);
    return { server, database };
  }

  it("keeps loopback open, for the health check", async () => {
    const port = await listen((await panel()).server);
    expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe("panel");
  });

  it("hangs up on connections that came in through another network", async () => {
    const { server, database } = await panel();
    const socket = connect({ port: database, host: "127.0.0.1" });
    // As Node hands over a connection that arrived on a project's network.
    Object.defineProperty(socket, "localAddress", { value: "::ffff:172.20.0.5" });
    server.emit("connection", socket);
    expect(socket.destroyed).toBe(true);
  });
});

describe("the files a build can read", () => {
  it("refuses a Dockerfile that is a link to a file outside the repository", async () => {
    const root = await mkdtemp(join(tmpdir(), "nocap-link-"));
    const repo = await mkdtemp(join(tmpdir(), "nocap-repo-"));
    try {
      await writeFile(join(root, "secret"), "FROM scratch");
      // A folder link: Windows lets anyone make those, so this also runs there.
      await symlink(root, join(repo, "deploy"), "junction");
      const build = (file: string) => new DockerCliRuntime().build(repo, file, "x", () => {});
      await expect(build("deploy/secret")).rejects.toThrow("outside the repository");
      await expect(build("Dockerfile")).rejects.toThrow("There is no Dockerfile");
    } finally {
      await rm(repo, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  });
});

it("keeps an app's variables from steering the docker command", () => {
  const env = { API_KEY: "s3cret", DOCKER_HOST: "tcp://elsewhere:2375" };
  expect(envFlags(env)).toEqual(["--env", "API_KEY", "--env", "DOCKER_HOST=tcp://elsewhere:2375"]);
  expect(forContainer(env)).toEqual({ API_KEY: "s3cret" });
});
