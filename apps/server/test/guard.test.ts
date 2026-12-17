import {
  createServer,
  request,
  type IncomingHttpHeaders,
  type OutgoingHttpHeaders,
  type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkContainer, panelRule, parsePath, proxyRule } from "../src/guard/rules";
import { createGuard } from "../src/guard/server";

const NET = "nocapcloud-1a2b3c4d";
const APP = "nocap-1a2b3c4d-5e6f7a8b";

/** What the Docker CLI sends for a plain `docker run`, cut down to the interesting parts. */
const container = (host: object = {}, top: object = {}) => ({
  Hostname: "",
  User: "",
  AttachStdout: false,
  Tty: false,
  Env: ["API_KEY=s3cret"],
  Cmd: null,
  Image: "nginx:alpine",
  Volumes: {},
  Entrypoint: null,
  OnBuild: null,
  Labels: { "nocap.app": "x", "traefik.enable": "true" },
  HostConfig: {
    Binds: null,
    ContainerIDFile: "",
    LogConfig: { Type: "", Config: {} },
    NetworkMode: NET,
    PortBindings: {},
    RestartPolicy: { Name: "unless-stopped", MaximumRetryCount: 0 },
    ConsoleSize: [0, 0],
    CapAdd: null,
    Privileged: false,
    MemorySwappiness: -1,
    MaskedPaths: null,
    ...host,
  },
  NetworkingConfig: { EndpointsConfig: { [NET]: { Aliases: ["nocap-1a2b3c4d"], Links: null } } },
  ...top,
});

describe("container rules", () => {
  it("keeps what Nocap sets and always adds the limits", () => {
    const checked = checkContainer(container({ Memory: 536870912 })) as ReturnType<
      typeof container
    >;
    expect(checked).toMatchObject({
      Image: "nginx:alpine",
      Env: ["API_KEY=s3cret"],
      HostConfig: {
        NetworkMode: NET,
        Memory: 536870912,
        PidsLimit: 4096,
        CapDrop: ["MKNOD", "NET_RAW"],
        SecurityOpt: ["no-new-privileges:true"],
        LogConfig: { Type: "json-file", Config: { "max-size": "20m", "max-file": "3" } },
        RestartPolicy: { Name: "unless-stopped" },
      },
      NetworkingConfig: { EndpointsConfig: { [NET]: { Aliases: ["nocap-1a2b3c4d"] } } },
    });
    expect(checked.HostConfig).not.toHaveProperty("MaskedPaths");
  });

  it.each([
    ["privileged", { Privileged: true }],
    ["privileged in another letter case", { privileged: true }],
    ["a folder of the server", { Binds: ["/:/host"] }],
    ["the Docker socket", { Binds: ["/var/run/docker.sock:/var/run/docker.sock"] }],
    ["the panel's database volume", { Binds: ["nocapcloud_postgres-data:/data"] }],
    ["a volume with options", { Binds: ["nocap-db-1a2b3c4d-data:/data:rshared"] }],
    ["mounts", { Mounts: [{ Type: "bind", Source: "/", Target: "/host" }] }],
    ["the server's network", { NetworkMode: "host" }],
    ["another container's network", { NetworkMode: "container:nocap-postgres" }],
    ["the panel's network", { NetworkMode: "nocapcloud" }],
    ["the server's processes", { PidMode: "host" }],
    ["extra capabilities", { CapAdd: ["SYS_ADMIN"] }],
    ["devices", { Devices: [{ PathOnHost: "/dev/sda" }] }],
    ["published ports", { PortBindings: { "22/tcp": [{ HostPort: "22" }] } }],
    ["volumes of other containers", { VolumesFrom: ["nocap-postgres"] }],
    ["another cgroup", { CgroupParent: "/" }],
    ["another runtime", { Runtime: "custom" }],
  ])("refuses %s", (_name, host) => {
    expect(() => checkContainer(container(host))).toThrow();
  });

  it("drops settings that loosen a container when they are empty", () => {
    const checked = checkContainer(
      container({
        MaskedPaths: [],
        maskedPaths: [],
        ReadonlyPaths: [],
        SecurityOpt: ["seccomp=unconfined"],
      }),
    );
    expect(JSON.stringify(checked)).not.toMatch(/masked|readonly|unconfined/i);
  });

  it("refuses foreign labels, aliases and networks", () => {
    const labels = { "com.docker.compose.project": "nocapcloud", "nocap.app": "x" };
    expect(() => checkContainer(container({}, { Labels: labels }))).toThrow("label");
    expect(() => checkContainer(container({}, { Labels: {} }))).toThrow("label");
    const link = (name: string, alias: string) => ({
      NetworkingConfig: { EndpointsConfig: { [name]: { Aliases: [alias] } } },
    });
    expect(() => checkContainer(container({}, link(NET, "postgres")))).toThrow("alias");
    expect(() => checkContainer(container({}, link("nocapcloud", "nocap-1a2b3c4d")))).toThrow();
  });
});

describe("path rules", () => {
  it("does not accept paths that Docker could read another way", () => {
    for (const path of ["/v1.47/../exec", "//exec/x", "/containers/%2e%2e/json", "http://x/y"]) {
      expect(parsePath(path)).toBeNull();
    }
    expect(parsePath("/v1.47/containers/json?all=1")?.path).toBe("/containers/json");
  });

  it.each([
    ["POST", "/containers/nocap-postgres/exec"],
    ["POST", "/exec/abc/start"],
    ["GET", "/containers/nocap/archive?path=/"],
    ["GET", "/containers/nocap/export"],
    ["POST", "/commit?container=nocap"],
    ["POST", "/volumes/create"],
    ["DELETE", "/volumes/nocapcloud_postgres-data"],
    ["DELETE", "/networks/nocapcloud"],
    ["POST", "/networks/nocapcloud/connect"],
    ["POST", "/images/create?fromSrc=-"],
    ["POST", "/images/create?a?&fromSrc=-"],
    ["POST", "/containers/create?name=nocap-1a2b3c4d&name=other"],
    ["POST", "/containers/create?name=nocap-postgres"],
    ["POST", "/containers/create"],
    ["POST", "/build"],
    ["POST", "/plugins/pull"],
    ["POST", "/swarm/init"],
    ["POST", "/containers/x/update"],
    ["PUT", "/containers/x/archive"],
    ["POST", "/images/load"],
  ])("the panel cannot %s %s", (method, path) => {
    expect(panelRule(method, `/v1.47${path}`).kind).toBe("refuse");
  });

  it("Traefik can only look", () => {
    expect(proxyRule("GET", "/v1.24/containers/json").kind).toBe("allow");
    expect(proxyRule("GET", "/v1.24/containers/abc/json").kind).toBe("inspect");
    expect(proxyRule("GET", "/v1.24/containers/abc/logs").kind).toBe("refuse");
    expect(proxyRule("POST", "/v1.24/containers/abc/stop").kind).toBe("refuse");
    expect(proxyRule("POST", "/v1.24/containers/create?name=nocap-1a2b3c4d").kind).toBe("refuse");
  });
});

describe("the guard in front of a daemon", () => {
  const seen: Array<{ method: string; url: string; headers: IncomingHttpHeaders; body: string }> =
    [];
  let daemon: Server;
  let guard: Server;
  let refused: string[];
  let offered: string[];

  const port = (server: Server) => (server.address() as AddressInfo).port;
  const listen = (server: Server) =>
    new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const call = (method: string, path: string, body?: object) =>
    fetch(`http://127.0.0.1:${port(guard)}${path}`, {
      method,
      body: body ? JSON.stringify(body) : undefined,
    });

  beforeEach(async () => {
    seen.length = 0;
    offered = [];
    refused = [];
    daemon = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const url = req.url ?? "";
        const body = Buffer.concat(chunks).toString();
        seen.push({ method: req.method ?? "", url, headers: req.headers, body });
        const id = /\/containers\/([^/]+)\/json$/.exec(url)?.[1];
        if (id === "gone") return res.writeHead(404).end("{}");
        if (id) {
          const Labels = id.startsWith("nocap-1a2b") ? { "nocap.app": "x" } : {};
          const Name = id === "traefik-id" ? "/nocap-traefik" : `/${id}`;
          return res
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify({ Id: id, Name, Config: { Labels, Env: ["SECRET=1"] } }));
        }
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ ok: true }));
      });
    });
    daemon.on("upgrade", (req, socket) => {
      offered = req.headersDistinct["x-docker-expose-session-grpc-method"] ?? [];
      socket.write("HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\nhello ");
      let got = "";
      socket.on("data", (chunk: Buffer) => (got += chunk.toString()));
      // Like `docker run`: the client closes its side first, and still gets the rest.
      socket.on("end", () => socket.end(`after ${got}`));
    });
    await listen(daemon);
    guard = createGuard({
      rule: panelRule,
      daemon: { host: "127.0.0.1", port: port(daemon) },
      log: (line) => refused.push(line),
    });
    await listen(guard);
  });

  afterEach(() => {
    guard.closeAllConnections();
    guard.close();
    daemon.closeAllConnections();
    daemon.close();
  });

  it("sends a checked copy of the body, not the original", async () => {
    const res = await call("POST", `/v1.47/containers/create?name=${APP}`, container());
    expect(res.status).toBe(200);
    const sent = JSON.parse(seen[0]?.body ?? "") as ReturnType<typeof container>;
    expect(sent.HostConfig).toMatchObject({ SecurityOpt: ["no-new-privileges:true"] });
    expect(sent).not.toHaveProperty("Volumes");
  });

  it("stops a privileged container before it reaches Docker, and says so", async () => {
    const body = container({ Privileged: true });
    const res = await call("POST", `/v1.47/containers/create?name=${APP}`, body);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { message: string }).message).toContain("Privileged");
    expect(seen).toHaveLength(0);
    expect(refused).toHaveLength(1);
  });

  it("touches only containers Nocap started", async () => {
    expect((await call("DELETE", `/v1.47/containers/${APP}?force=1`)).status).toBe(200);
    expect((await call("DELETE", "/v1.47/containers/nocap-postgres?force=1")).status).toBe(403);
    expect((await call("POST", "/v1.47/containers/other-app/stop")).status).toBe(403);
    expect((await call("GET", "/v1.47/containers/other-app/logs")).status).toBe(403);
    // Traefik's log has the requests. Nothing else may be done to it.
    expect((await call("GET", "/v1.47/containers/traefik-id/logs")).status).toBe(200);
    expect((await call("POST", "/v1.47/containers/traefik-id/stop")).status).toBe(403);
    expect(seen.filter((r) => r.method !== "GET")).toHaveLength(1);
  });

  it("hides environment variables when a container is inspected", async () => {
    const text = await (await call("GET", "/v1.47/containers/nocap-postgres/json")).text();
    expect(text).toContain("nocap-postgres");
    expect(text).not.toContain("SECRET");
    expect((await call("GET", "/v1.47/containers/gone/json")).status).toBe(404);
  });

  it("lets only the panel, Traefik and Nocap's containers join a project network", async () => {
    const join = (name: string) =>
      call("POST", `/v1.47/networks/${NET}/connect`, { Container: name, EndpointConfig: {} });
    expect((await join("nocap-traefik")).status).toBe(200);
    expect((await join(APP)).status).toBe(200);
    expect((await join("nocap-postgres")).status).toBe(403);
  });

  it("does not take parameters from a form body", async () => {
    const res = await fetch(`http://127.0.0.1:${port(guard)}/v1.47/images/create?fromImage=x`, {
      method: "POST",
      body: new URLSearchParams({ fromSrc: "-" }),
    });
    expect(res.status).toBe(403);
  });

  const stream = (path: string, method = "POST", headers: OutgoingHttpHeaders = {}) =>
    new Promise<string>((resolve, reject) => {
      const req = request({
        host: "127.0.0.1",
        port: port(guard),
        method,
        path,
        headers: { ...headers, connection: "Upgrade", upgrade: "tcp" },
      });
      req.on("upgrade", (_res, socket, head) => {
        let text = head.toString();
        socket.on("data", (chunk: Buffer) => (text += chunk.toString()));
        socket.on("close", () => resolve(text));
        socket.end("input");
      });
      req.on("response", (res) => resolve(String(res.statusCode)));
      req.on("error", reject);
      req.end();
    });

  it("passes streams both ways, and refuses them on other containers", async () => {
    expect(await stream(`/v1.47/containers/${APP}/attach?stream=1`)).toBe("hello after input");
    expect(await stream("/v1.47/containers/nocap-postgres/attach?stream=1")).toBe("403");
    expect(await stream("/v1.47/exec/abc/start")).toBe("403");
    // As a stream, the answer would come back with the environment variables in it.
    expect(await stream("/v1.47/containers/nocap-postgres/json", "GET")).toBe("403");
  });

  it("keeps what a build offers in separate headers", async () => {
    const methods = ["/moby.filesync.v1.FileSync/DiffCopy", "/moby.filesync.v1.Auth/Credentials"];
    await stream("/session", "POST", { "x-docker-expose-session-grpc-method": methods });
    expect(offered).toEqual(methods);
  });
});
