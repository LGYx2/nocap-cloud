// How Nocap talks to Docker and Git. The real runtime runs the `docker` and `git` command line
// tools (both are in the Nocap image, and the Docker socket is mounted into the container).
// Tests use FakeRuntime instead, so they need neither.
import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { realpath, rm } from "node:fs/promises";
import { delimiter, join, sep } from "node:path";
import type { AppAction, DockerInfo } from "@nocap/shared";

/** Receives build output one line at a time. */
export type LogLine = (line: string) => void;

export interface RunOptions {
  appId: string;
  deploymentId: string;
  image: string;
  port: number;
  env: Record<string, string>;
  domains: string[];
  network: string;
  memoryMb?: number | null;
  cpus?: number | null;
}

export interface AppContainer {
  id: string;
  deploymentId: string;
  running: boolean;
}

export interface DatabaseRunOptions {
  databaseId: string;
  /** Container name, also its hostname on the network. */
  name: string;
  image: string;
  env: Record<string, string>;
  volume: string;
  dataPath: string;
  command?: string[];
  network: string;
}

export interface ReleaseOptions {
  name: string;
  image: string;
  env: Record<string, string>;
  /** One shell command line, run with `sh -c`. */
  command: string;
  network: string;
}

export interface ContainerStats {
  name: string;
  /** Percent of one core. */
  cpu: number;
  /** Bytes. */
  memory: number;
}

export interface Runtime {
  info(): Promise<DockerInfo>;
  /** Shallow clone of one branch. Returns the commit that was checked out. */
  clone(
    repoUrl: string,
    branch: string,
    dir: string,
    log: LogLine,
  ): Promise<{ sha: string; message: string }>;
  /** `args` are the build arguments: variables the Dockerfile reads with ARG. */
  build(
    dir: string,
    dockerfile: string,
    tag: string,
    log: LogLine,
    args?: Record<string, string>,
  ): Promise<void>;
  pull(image: string, log: LogLine): Promise<void>;
  /** Starts a container for the app and returns its id. */
  run(options: RunOptions, log: LogLine): Promise<string>;
  isRunning(containerId: string): Promise<boolean>;
  containers(appId: string): Promise<AppContainer[]>;
  remove(containerId: string): Promise<void>;
  /** Is the image still on this server? */
  hasImage(image: string): Promise<boolean>;
  /** The newest lines of a container, each with its time. `since` is a time Docker wrote. */
  logs(containerId: string, tail: number, since?: string): Promise<string>;
  /** Each line Traefik wrote since a time, with its time in front: one for each request. */
  proxyLogs(since: string, onLine: LogLine): Promise<void>;
  action(containerId: string, action: AppAction): Promise<void>;
  /** Runs a command to completion in a throwaway container (release commands). */
  runOnce(options: ReleaseOptions, log: LogLine): Promise<void>;
  /** Pulls the image and starts a database container with its data in a named volume. */
  startDatabase(options: DatabaseRunOptions, log: LogLine): Promise<string>;
  databaseContainer(databaseId: string): Promise<AppContainer | null>;
  removeVolume(name: string): Promise<void>;
  /** Creates the network if needed, and lets the panel and Traefik reach what runs in it. */
  ensureNetwork(name: string): Promise<void>;
  removeNetwork(name: string): Promise<void>;
  /** After an update the panel and Traefik are new containers: puts them back in every network. */
  rejoinNetworks(): Promise<void>;
  /** CPU and memory of running Nocap containers. */
  stats(): Promise<ContainerStats[]>;
}

/** Codes that color text in a terminal. In the panel they would show up as odd characters. */
const COLOR_CODES = new RegExp(String.raw`\u001b\[[0-9;?]*[A-Za-z]`, "g");

/** Output and errors arrive as two streams. The time Docker puts first puts them back in order. */
export function inOrder(lines: string[]): string[] {
  const time = (line: string) => line.split(" ", 1)[0] ?? "";
  return lines
    .map((line) => ({ line, at: time(line) }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .map(({ line }) => line);
}

/** Turns "45.2MiB" or "1.1GB" into bytes. */
export function parseSize(text: string): number {
  const match = /^([\d.]+)\s*([kKMGT]?i?B)$/.exec(text.trim());
  if (!match) return 0;
  const units: Record<string, number> = {
    B: 1,
    kB: 1e3,
    KB: 1e3,
    MB: 1e6,
    GB: 1e9,
    TB: 1e12,
    KiB: 1024,
    MiB: 1024 ** 2,
    GiB: 1024 ** 3,
    TiB: 1024 ** 4,
  };
  return Math.round(Number(match[1]) * (units[match[2] ?? "B"] ?? 1));
}

/** Parses `docker stats --format "{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}"` output. */
export function parseStats(output: string): ContainerStats[] {
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name = "", cpu = "", mem = ""] = line.split("\t");
      return {
        name,
        cpu: Number.parseFloat(cpu) || 0,
        memory: parseSize(mem.split("/")[0] ?? ""),
      };
    });
}

const PASSED_ON = [
  ...["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONFIG", "SYSTEMROOT"],
  ...["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"],
];

/**
 * Only these reach `docker` and `git`, plus the variables meant for the container. The panel's own
 * environment holds the master key and the database password.
 */
function dockerEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of PASSED_ON) if (process.env[name]) env[name] = process.env[name];
  return { ...env, ...extra };
}

/** Short ids keep container and router names readable: nocap-1a2b3c4d. */
export const short = (id: string) => id.replaceAll("-", "").slice(0, 8);

/** Names the docker command itself reads. An app may use them too, without steering the command. */
const READ_BY_DOCKER = /^(DOCKER_|BUILDX_|BUILDKIT_)|^(PATH|HOME|SYSTEMROOT)$/i;

/**
 * `--env NAME` (or `--build-arg NAME`) with no value copies NAME from the environment of the docker command, so values
 * never appear in the process list or in a file on disk.
 */
export const envFlags = (env: Record<string, string>, flag = "--env") =>
  Object.entries(env).flatMap(([name, value]) => [
    flag,
    READ_BY_DOCKER.test(name) ? `${name}=${value}` : name,
  ]);
export const forContainer = (env: Record<string, string>) =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !READ_BY_DOCKER.test(name)));

const PROJECT_PREFIX = "nocapcloud-";
/**
 * Each project has its own network, so its apps and databases cannot reach those of another.
 * The name sorts after "nocapcloud": Docker sends a container's outside traffic through the first.
 */
export const projectNetwork = (projectId: string) => PROJECT_PREFIX + short(projectId);

/** The panel checks that apps answer, and Traefik sends visitors to them. */
const STACK_CONTAINERS = ["nocap", "nocap-traefik"];

/** Docker labels that make Traefik route the app's domains to it, with Let's Encrypt HTTPS. */
export function traefikLabels(options: RunOptions): Record<string, string> {
  if (options.domains.length === 0) return {};
  const router = `nocap-${short(options.appId)}`;
  const rule = options.domains.map((domain) => `Host(\`${domain}\`)`).join(" || ");
  return {
    "traefik.enable": "true",
    "traefik.docker.network": options.network,
    [`traefik.http.routers.${router}.rule`]: rule,
    [`traefik.http.routers.${router}.entrypoints`]: "websecure",
    [`traefik.http.routers.${router}.tls.certresolver`]: "letsencrypt",
    [`traefik.http.services.${router}.loadbalancer.server.port`]: String(options.port),
  };
}

/** Finds a program on PATH once, so the environment we pass to `docker run` cannot change it. */
function findBinary(name: string): string {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not in this folder.
    }
  }
  return name;
}

/**
 * For every container. Programs cannot gain rights through setuid files, fake network packets or
 * make device files, and a runaway app cannot use up the server's processes.
 */
const HARDENING = [
  ...["--security-opt", "no-new-privileges:true"],
  ...["--cap-drop", "NET_RAW", "--cap-drop", "MKNOD"],
  ...["--pids-limit", "4096"],
  // Docker keeps every line of a container forever unless told otherwise.
  ...["--log-driver", "json-file", "--log-opt", "max-size=20m", "--log-opt", "max-file=3"],
];

interface ExecOptions {
  log?: LogLine;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** Only `log` gets the output. For a lot of it. */
  discard?: boolean;
}

export class CommandError extends Error {
  constructor(
    message: string,
    readonly output: string,
  ) {
    super(message);
  }
}

/** Runs a command without a shell. Streams its output to `log` and returns stdout. */
/** Cuts output into lines. A chunk can end in the middle of one: the rest waits for the next. */
export function lineReader(log?: LogLine) {
  let rest = "";
  return {
    write(text: string) {
      if (!log) return;
      const lines = (rest + text).split(/\r?\n/);
      rest = lines.pop() ?? "";
      for (const line of lines) if (line) log(line);
    },
    end() {
      if (rest) log?.(rest);
      rest = "";
    },
  };
}

function exec(command: string, args: string[], options: ExecOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: options.env ?? dockerEnv(),
      stdio: ["ignore", "pipe", "pipe"],
      timeout: options.timeoutMs ?? 30 * 60_000,
    });
    let stdout = "";
    let tail = "";
    const lines = { stdout: lineReader(options.log), stderr: lineReader(options.log) };
    const onData = (text: string, stream: "stdout" | "stderr") => {
      if (stream === "stdout" && !options.discard) stdout += text;
      tail = (tail + text).slice(-4000);
      lines[stream].write(text);
    };
    child.stdout.setEncoding("utf8").on("data", (text: string) => onData(text, "stdout"));
    child.stderr.setEncoding("utf8").on("data", (text: string) => onData(text, "stderr"));
    child.on("error", (err) =>
      reject(new CommandError(`Could not run ${command}: ${err.message}`, tail)),
    );
    child.on("close", (code) => {
      lines.stdout.end();
      lines.stderr.end();
      if (code === 0) resolve(stdout);
      else reject(new CommandError(`${args[0] ?? command} failed (exit code ${code})`, tail));
    });
  });
}

export class DockerCliRuntime implements Runtime {
  private readonly docker = findBinary("docker");
  private readonly git = findBinary("git");

  private infoCache: { value: DockerInfo; expires: number } | null = null;

  async info(): Promise<DockerInfo> {
    // The dashboard refreshes every few seconds; ask Docker at most every 10 seconds.
    if (this.infoCache && this.infoCache.expires > Date.now()) return this.infoCache.value;
    const value = await this.readInfo();
    this.infoCache = { value, expires: Date.now() + 10_000 };
    return value;
  }

  private async readInfo(): Promise<DockerInfo> {
    try {
      const version = (
        await exec(this.docker, ["version", "--format", "{{.Server.Version}}"], {
          timeoutMs: 5000,
        })
      ).trim();
      const ids = await exec(this.docker, ["ps", "-q"], { timeoutMs: 5000 });
      return {
        available: true,
        version,
        containersRunning: ids.split("\n").filter(Boolean).length,
      };
    } catch {
      return { available: false, version: null, containersRunning: 0 };
    }
  }

  async clone(repoUrl: string, branch: string, dir: string, log: LogLine) {
    await exec(
      this.git,
      ["clone", "--depth", "1", "--single-branch", "--branch", branch, "--", repoUrl, dir],
      // Never ask for a password: private repositories arrive with Git providers (v0.0.3).
      {
        log,
        env: dockerEnv({ GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https:http" }),
        timeoutMs: 10 * 60_000,
      },
    );
    const sha = (await exec(this.git, ["-C", dir, "rev-parse", "HEAD"])).trim();
    const message = (await exec(this.git, ["-C", dir, "log", "-1", "--pretty=%s"])).trim();
    // .git/config holds the clone address, which can include a token. Remove it so it never ends
    // up in the image through `COPY . .`.
    await rm(join(dir, ".git"), { recursive: true, force: true });
    return { sha, message };
  }

  async build(
    dir: string,
    dockerfile: string,
    tag: string,
    log: LogLine,
    args: Record<string, string> = {},
  ) {
    // A repository can hold a link to a file outside it, and a failed build prints the Dockerfile.
    const [root, file] = await Promise.all([
      realpath(dir),
      realpath(join(dir, dockerfile)).catch(() => {
        throw new CommandError(`There is no ${dockerfile} in the repository`, "");
      }),
    ]);
    if (!file.startsWith(root + sep)) {
      throw new CommandError(`${dockerfile} points outside the repository`, "");
    }
    const flags = envFlags(args, "--build-arg");
    await exec(
      this.docker,
      ["build", "--progress", "plain", ...flags, "-f", file, "-t", tag, root],
      { log, env: dockerEnv({ ...forContainer(args), DOCKER_BUILDKIT: "1" }) },
    );
  }

  async pull(image: string, log: LogLine) {
    await exec(this.docker, ["pull", image], { log, timeoutMs: 15 * 60_000 });
  }

  async run(options: RunOptions, log: LogLine): Promise<string> {
    const labels = {
      "nocap.app": options.appId,
      "nocap.deployment": options.deploymentId,
      ...traefikLabels(options),
    };
    const args = [
      "run",
      "--detach",
      "--name",
      `nocap-${short(options.appId)}-${short(options.deploymentId)}`,
      "--network",
      options.network,
      "--network-alias",
      `nocap-${short(options.appId)}`,
      "--restart",
      "unless-stopped",
      ...HARDENING,
    ];
    if (options.memoryMb) {
      // The same number for both: no swap on top, so one app cannot slow the whole server down.
      args.push("--memory", `${options.memoryMb}m`, "--memory-swap", `${options.memoryMb}m`);
    }
    if (options.cpus) args.push("--cpus", String(options.cpus));
    for (const [key, value] of Object.entries(labels)) args.push("--label", `${key}=${value}`);
    args.push(...envFlags(options.env));
    args.push(options.image);

    const env = dockerEnv(forContainer(options.env));
    const id = (await exec(this.docker, args, { log, env, timeoutMs: 120_000 })).trim();
    return id.slice(0, 12);
  }

  async isRunning(containerId: string) {
    try {
      const state = await exec(this.docker, [
        "container",
        "inspect",
        "-f",
        "{{.State.Running}}",
        containerId,
      ]);
      return state.trim() === "true";
    } catch {
      return false;
    }
  }

  async containers(appId: string): Promise<AppContainer[]> {
    const output = await exec(this.docker, [
      "ps",
      "-a",
      "--filter",
      `label=nocap.app=${appId}`,
      "--format",
      '{{.ID}}\t{{.Label "nocap.deployment"}}\t{{.State}}',
    ]);
    return output
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [id = "", deploymentId = "", state = ""] = line.split("\t");
        return { id, deploymentId, running: state === "running" };
      });
  }

  async remove(containerId: string) {
    await exec(this.docker, ["rm", "--force", containerId]);
  }

  async logs(containerId: string, tail: number, since?: string) {
    const args = ["logs", "--tail", String(tail), "--timestamps"];
    if (since) args.push("--since", since);
    const lines: string[] = [];
    await exec(this.docker, [...args, containerId], {
      log: (line) => lines.push(line.replace(COLOR_CODES, "")),
    });
    return inOrder(lines).join("\n");
  }

  async hasImage(image: string) {
    try {
      await exec(this.docker, ["image", "inspect", "--format", "{{.Id}}", image]);
      return true;
    } catch (err) {
      if (err instanceof CommandError && /no such image/i.test(err.output)) return false;
      throw err;
    }
  }

  async proxyLogs(since: string, onLine: LogLine) {
    await exec(this.docker, ["logs", "--timestamps", "--since", since, "nocap-traefik"], {
      log: onLine,
      discard: true,
      timeoutMs: 60_000,
    });
  }

  async action(containerId: string, action: AppAction) {
    await exec(this.docker, [action, containerId], { timeoutMs: 60_000 });
  }

  async runOnce(options: ReleaseOptions, log: LogLine) {
    const args = [
      "run",
      "--rm",
      "--name",
      options.name,
      "--network",
      options.network,
      ...HARDENING,
    ];
    args.push("--label", "nocap.release=true");
    args.push(...envFlags(options.env));
    args.push("--entrypoint", "sh", options.image, "-c", options.command);
    try {
      await exec(this.docker, args, {
        log,
        env: dockerEnv(forContainer(options.env)),
        timeoutMs: 15 * 60_000,
      });
    } catch (err) {
      // On a timeout the docker command is killed but the container keeps going; stop it.
      await exec(this.docker, ["rm", "--force", options.name]).catch(() => undefined);
      throw err;
    }
  }

  async startDatabase(options: DatabaseRunOptions, log: LogLine) {
    await exec(this.docker, ["pull", options.image], { log, timeoutMs: 15 * 60_000 });
    const args = [
      "run",
      "--detach",
      "--name",
      options.name,
      "--network",
      options.network,
      "--network-alias",
      options.name,
      "--restart",
      "unless-stopped",
      ...HARDENING,
      "--label",
      `nocap.database=${options.databaseId}`,
      "--volume",
      `${options.volume}:${options.dataPath}`,
    ];
    args.push(...envFlags(options.env));
    args.push(options.image, ...(options.command ?? []));
    const id = await exec(this.docker, args, {
      log,
      env: dockerEnv(forContainer(options.env)),
      timeoutMs: 120_000,
    });
    return id.trim().slice(0, 12);
  }

  async databaseContainer(databaseId: string): Promise<AppContainer | null> {
    const output = await exec(this.docker, [
      "ps",
      "-a",
      "--filter",
      `label=nocap.database=${databaseId}`,
      "--format",
      "{{.ID}}\t{{.State}}",
    ]);
    const [line] = output.split("\n").filter(Boolean);
    if (!line) return null;
    const [id = "", state = ""] = line.split("\t");
    return { id, deploymentId: "", running: state === "running" };
  }

  async removeVolume(name: string) {
    await exec(this.docker, ["volume", "rm", "--force", name]);
  }

  async ensureNetwork(name: string) {
    const exists = await exec(this.docker, ["network", "inspect", "-f", "{{.Name}}", name]).then(
      () => true,
      () => false,
    );
    if (!exists) await this.createNetwork(name);
    for (const container of STACK_CONTAINERS) await this.join(name, container);
  }

  private async createNetwork(name: string) {
    const args = ["network", "create", "--driver", "bridge"];
    try {
      await exec(this.docker, [...args, name]);
      return;
    } catch (err) {
      // Docker has address ranges for about 30 networks. After that, pick small ones here.
      if (!(err instanceof CommandError) || !/address pool/i.test(err.output)) throw err;
    }
    for (let i = 0; i < 256; i++) {
      try {
        await exec(this.docker, [...args, "--subnet", `10.213.${i}.0/24`, name]);
        return;
      } catch (err) {
        if (!(err instanceof CommandError) || !/overlap/i.test(err.output)) throw err;
      }
    }
    throw new CommandError("No free address range for another project network", "");
  }

  private async join(network: string, container: string) {
    try {
      await exec(this.docker, ["network", "connect", network, container]);
    } catch (err) {
      // Already there, or not running here, as in development.
      const output = err instanceof CommandError ? err.output : "";
      if (!/already exists|no such container/i.test(output)) throw err;
    }
  }

  async removeNetwork(name: string) {
    for (const container of STACK_CONTAINERS) {
      const args = ["network", "disconnect", "--force", name, container];
      await exec(this.docker, args).catch(() => undefined);
    }
    await exec(this.docker, ["network", "rm", name]);
  }

  async rejoinNetworks() {
    const names = (text: string) => text.split(/\s+/).filter((n) => n.startsWith(PROJECT_PREFIX));
    const wanted = names(
      await exec(this.docker, [
        ...["network", "ls", "--filter", `name=${PROJECT_PREFIX}`],
        ...["--format", "{{.Name}}"],
      ]),
    );
    if (wanted.length === 0) return;
    for (const container of STACK_CONTAINERS) {
      const format = "{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}";
      const current = await exec(this.docker, [
        ...["container", "inspect", "-f", format, container],
      ]).catch(() => null);
      if (current === null) continue;
      const joined = new Set(names(current));
      for (const name of wanted) if (!joined.has(name)) await this.join(name, container);
    }
  }

  private statsCache: { value: Promise<ContainerStats[]>; expires: number } | null = null;

  stats(): Promise<ContainerStats[]> {
    // `docker stats` takes a second or two; every open panel tab shares one reading, and calls
    // that arrive while a reading is running wait for it instead of starting another.
    if (this.statsCache && this.statsCache.expires > Date.now()) return this.statsCache.value;
    const value = exec(
      this.docker,
      ["stats", "--no-stream", "--format", "{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}"],
      { timeoutMs: 15_000 },
    ).then((output) => parseStats(output).filter((s) => s.name.startsWith("nocap-")));
    this.statsCache = { value, expires: Date.now() + 10_000 };
    value.catch(() => {
      this.statsCache = null;
    });
    return value;
  }
}
