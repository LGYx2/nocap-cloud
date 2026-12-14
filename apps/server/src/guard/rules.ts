// What the Docker guard lets through. Docker's API is as powerful as root on the server, so this is
// a list of what Nocap needs, and everything else is refused: no privileged containers, no host
// folders, no commands inside other containers, nothing on containers Nocap did not create.

export type Verdict =
  | { kind: "allow" }
  /** Only when the container carries one of Nocap's labels. */
  | { kind: "own-container"; id: string; orProxy?: boolean }
  /** The details of a container, without its environment variables unless it is Nocap's. */
  | { kind: "inspect"; id: string }
  /** Replace the request body with a checked copy. */
  | { kind: "body"; check: (body: unknown) => unknown; container?: boolean }
  | { kind: "refuse"; reason: string };

export class RefusedError extends Error {}

const ALLOW: Verdict = { kind: "allow" };
const refuse = (reason: string): Verdict => ({ kind: "refuse", reason });

/** Networks of projects. Sorted after "nocapcloud", so Docker keeps that one as the way out. */
export const PROJECT_NETWORK = /^nocapcloud-[0-9a-f]{8}$/;
const CONTAINER_NAME = /^nocap-(db-)?[0-9a-f]{8}(-[0-9a-z]+)*$/;
const ALIAS = /^nocap-(db-)?[0-9a-f]{8}$/;
const DATABASE_VOLUME = /^nocap-db-[0-9a-f]{8}-data$/;
/** The panel and Traefik join project networks to reach the apps. */
export const PROXY_CONTAINER = "nocap-traefik";
const STACK_CONTAINERS = ["nocap", PROXY_CONTAINER];
/** Containers Nocap starts carry one of these. The guard, Postgres and Traefik do not. */
export const OWN_LABELS = ["nocap.app", "nocap.database", "nocap.release"];

/** Splits "/v1.47/containers/json?all=1". Returns null for anything that is not a plain path. */
export function parsePath(url: string): { path: string; query: URLSearchParams } | null {
  const mark = url.indexOf("?");
  const raw = mark < 0 ? url : url.slice(0, mark);
  const query = mark < 0 ? "" : url.slice(mark + 1);
  // No escapes, "..", or "//": the daemon could read those differently from this check.
  if (!/^\/[A-Za-z0-9_.:@/-]*$/.test(raw) || raw.includes("..") || raw.includes("//")) return null;
  return { path: raw.replace(/^\/v\d+\.\d+(?=\/)/, ""), query: new URLSearchParams(query) };
}

const ID = "([A-Za-z0-9][A-Za-z0-9_.-]*)";
const CONTAINER_READ = new RegExp(`^/containers/${ID}/logs$`);
const CONTAINER_STATS = new RegExp(`^/containers/${ID}/stats$`);
const CONTAINER_INSPECT = new RegExp(`^/containers/${ID}/json$`);
const CONTAINER_WRITE = new RegExp(`^/containers/${ID}/(start|stop|restart|wait|attach)$`);
const CONTAINER = new RegExp(`^/containers/${ID}$`);
const VOLUME = new RegExp(`^/volumes/${ID}$`);
const NETWORK = new RegExp(`^/networks/${ID}$`);
const NETWORK_LINK = new RegExp(`^/networks/${ID}/(connect|disconnect)$`);

/** Calls that turn their connection into a stream: builds, and the output of `docker run`. */
export function mayStream(method: string, url: string): boolean {
  const path = parsePath(url)?.path ?? "";
  const attach = CONTAINER_WRITE.exec(path)?.[2] === "attach";
  return method === "POST" && (attach || path === "/session" || path === "/grpc");
}

const COMMON_READS = new Set(["/_ping", "/version", "/events", "/containers/json"]);

/** Traefik only looks: it finds containers and reads their labels. */
export function proxyRule(method: string, url: string): Verdict {
  const parsed = parsePath(url);
  if (!parsed) return refuse("unexpected path");
  if (method !== "GET" && method !== "HEAD") return refuse("this socket is read-only");
  if (COMMON_READS.has(parsed.path)) return ALLOW;
  const inspect = CONTAINER_INSPECT.exec(parsed.path);
  if (inspect) return { kind: "inspect", id: inspect[1] ?? "" };
  return refuse("not needed by the proxy");
}

/** The panel: deploys apps, runs databases, reads logs and usage. */
export function panelRule(method: string, url: string): Verdict {
  const parsed = parsePath(url);
  if (!parsed) return refuse("unexpected path");
  const { path, query } = parsed;

  if (method === "GET" || method === "HEAD") {
    if (COMMON_READS.has(path) || path === "/info" || path === "/networks") return ALLOW;
    const inspect = CONTAINER_INSPECT.exec(path);
    if (inspect) return { kind: "inspect", id: inspect[1] ?? "" };
    if (CONTAINER_STATS.test(path) || NETWORK.test(path)) return ALLOW;
    const logs = CONTAINER_READ.exec(path);
    // Traefik's log too: that is where requests are counted.
    if (logs) return { kind: "own-container", id: logs[1] ?? "", orProxy: true };
    if (path === "/images/json" || /^\/images\/.+\/json$/.test(path)) return ALLOW;
    return refuse("not needed by the panel");
  }

  if (method === "DELETE") {
    const container = CONTAINER.exec(path);
    if (container) return { kind: "own-container", id: container[1] ?? "" };
    if (DATABASE_VOLUME.test(VOLUME.exec(path)?.[1] ?? "")) return ALLOW;
    if (PROJECT_NETWORK.test(NETWORK.exec(path)?.[1] ?? "")) return ALLOW;
    return refuse("not something Nocap made");
  }

  if (method !== "POST") return refuse("unexpected method");
  // Builds run inside BuildKit, which has its own sandbox. It gets files only from the panel.
  if (path === "/session" || path === "/grpc") return ALLOW;
  if (path === "/images/create") {
    return query.has("fromSrc") ? refuse("images are only pulled, not imported") : ALLOW;
  }
  if (path === "/containers/create") {
    const names = query.getAll("name");
    if (names.length !== 1 || !CONTAINER_NAME.test(names[0] ?? "")) {
      return refuse("the container name is not one of Nocap's");
    }
    return { kind: "body", check: checkContainer };
  }
  if (path === "/networks/create") return { kind: "body", check: checkNetwork };
  const link = NETWORK_LINK.exec(path);
  if (link) {
    if (!PROJECT_NETWORK.test(link[1] ?? "")) return refuse("not a project network");
    return { kind: "body", check: checkNetworkLink, container: true };
  }
  const write = CONTAINER_WRITE.exec(path);
  if (write) return { kind: "own-container", id: write[1] ?? "" };
  return refuse("not needed by the panel");
}

// ---------------------------------------------------------------- request bodies

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What the Docker CLI sends for options nobody set. */
function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === "" || value === 0) {
    return true;
  }
  if (Array.isArray(value)) return value.every(isEmpty);
  return isObject(value) && Object.values(value).every(isEmpty);
}

/**
 * Copies the listed keys into a new object through their checks. Other keys must be empty, and
 * are left out. (Docker reads key names in any letter case, so passing them on is not safe.)
 */
function pick(source: unknown, where: string, keys: Record<string, (value: unknown) => unknown>) {
  if (!isObject(source)) throw new RefusedError(`${where} is missing`);
  const result: Json = {};
  for (const [key, value] of Object.entries(source)) {
    const check = Object.hasOwn(keys, key) ? keys[key] : undefined;
    if (check) {
      if (!isEmpty(value)) result[key] = check(value);
    } else if (!isEmpty(value) && !(key === "MemorySwappiness" && value === -1)) {
      throw new RefusedError(`${where}.${key} is not allowed`);
    }
  }
  return result;
}

const text = (value: unknown): string => {
  if (typeof value !== "string") throw new RefusedError("expected text");
  return value;
};
const texts = (value: unknown): string[] => {
  if (!Array.isArray(value)) throw new RefusedError("expected a list of text");
  return value.map(text);
};
const flag = (value: unknown): boolean => {
  if (typeof value !== "boolean") throw new RefusedError("expected true or false");
  return value;
};
const amount = (value: unknown): number => {
  if (!Number.isSafeInteger(value) || Number(value) < 0)
    throw new RefusedError("expected a number");
  return value as number;
};
const matching = (pattern: RegExp, what: string) => (value: unknown) => {
  if (!pattern.test(text(value))) throw new RefusedError(`${what} is not one of Nocap's`);
  return value;
};

const labels = (value: unknown): Json => {
  if (!isObject(value)) throw new RefusedError("expected labels");
  for (const [key, label] of Object.entries(value)) {
    text(label);
    if (!/^(nocap|traefik)\./.test(key)) throw new RefusedError(`label ${key} is not allowed`);
  }
  return value;
};

/** Only a database's own volume, never a folder of the server. */
const binds = (value: unknown): string[] =>
  texts(value).map((bind) => {
    const [volume = "", path = "", ...rest] = bind.split(":");
    if (!DATABASE_VOLUME.test(volume) || !path.startsWith("/") || rest.length > 0) {
      throw new RefusedError("only database volumes can be mounted");
    }
    return bind;
  });

const network = matching(PROJECT_NETWORK, "network");
const endpoint = (value: unknown) =>
  pick(value, "EndpointConfig", {
    Aliases: (aliases) => texts(aliases).map(matching(ALIAS, "alias")),
  });

/** Every container runs without these, whatever the request says. */
const DROPPED = ["MKNOD", "NET_RAW"];
const PIDS_LIMIT = 4096;
const LOG_LIMIT = { "max-size": "20m", "max-file": "3" };

export function checkContainer(body: unknown): unknown {
  const result = pick(body, "container", {
    Image: text,
    Env: texts,
    Cmd: texts,
    Entrypoint: texts,
    Labels: labels,
    User: text,
    WorkingDir: text,
    Tty: flag,
    OpenStdin: flag,
    StdinOnce: flag,
    AttachStdin: flag,
    AttachStdout: flag,
    AttachStderr: flag,
    HostConfig: (host) =>
      pick(host, "HostConfig", {
        Binds: binds,
        NetworkMode: network,
        AutoRemove: flag,
        RestartPolicy: (policy) =>
          pick(policy, "RestartPolicy", { Name: text, MaximumRetryCount: amount }),
        Memory: amount,
        MemorySwap: amount,
        NanoCpus: amount,
        PidsLimit: amount,
        // Set below for every container, so what the request says does not matter.
        CapDrop: texts,
        SecurityOpt: texts,
        LogConfig: () => undefined,
      }),
    NetworkingConfig: (config) =>
      pick(config, "NetworkingConfig", {
        EndpointsConfig: (endpoints) =>
          Object.fromEntries(
            Object.entries(isObject(endpoints) ? endpoints : {}).map(([name, value]) => [
              network(name),
              endpoint(value ?? {}),
            ]),
          ),
      }),
  });
  const host = (result.HostConfig ?? {}) as Json;
  if (!host.NetworkMode) throw new RefusedError("a project network is needed");
  const own = (result.Labels ?? {}) as Json;
  if (!OWN_LABELS.some((label) => own[label])) throw new RefusedError("a Nocap label is needed");
  host.CapDrop = DROPPED;
  host.SecurityOpt = ["no-new-privileges:true"];
  // Without a limit, one app that writes a lot fills the disk of the server.
  host.LogConfig = { Type: "json-file", Config: LOG_LIMIT };
  host.PidsLimit = Math.min(Number(host.PidsLimit ?? PIDS_LIMIT), PIDS_LIMIT);
  return { ...result, HostConfig: host };
}

export function checkNetwork(body: unknown): unknown {
  const result = pick(body, "network", {
    Name: network,
    Driver: (value) => {
      if (value !== "bridge") throw new RefusedError("only bridge networks are allowed");
      return value;
    },
    CheckDuplicate: flag,
    // The CLI asks for IPv4 by name since Docker 28. It is on anyway.
    EnableIPv4: flag,
    Labels: labels,
    IPAM: (ipam) =>
      pick(ipam, "IPAM", {
        Driver: (value) => {
          if (value !== "default") throw new RefusedError("that IPAM driver is not allowed");
          return value;
        },
        Config: (config) =>
          (Array.isArray(config) ? config : []).map((entry) =>
            pick(entry, "IPAM.Config", {
              Subnet: (value) => {
                if (!/^10\.\d{1,3}\.\d{1,3}\.0\/24$/.test(text(value))) {
                  throw new RefusedError("that address range is not allowed");
                }
                return value;
              },
            }),
          ),
      }),
  });
  if (!result.Name) throw new RefusedError("a network name is needed");
  return { ...result, Driver: "bridge" };
}

/** Returns the checked body. The caller also checks that `Container` is one of Nocap's. */
export function checkNetworkLink(body: unknown): unknown {
  const result = pick(body, "link", { Container: text, Force: flag, EndpointConfig: endpoint });
  if (!result.Container) throw new RefusedError("a container is needed");
  return result;
}

export const isStackContainer = (name: string) => STACK_CONTAINERS.includes(name);
