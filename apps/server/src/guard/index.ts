// The Docker guard: a small process that holds the only connection to Docker. The panel and Traefik
// get their own sockets from it, each with just the calls they need. It has no network, so the
// only way to talk to it is through those sockets.
import { chmodSync, rmSync } from "node:fs";
import { join } from "node:path";
import { panelRule, proxyRule } from "./rules";
import { createGuard } from "./server";

const daemon = { socketPath: process.env.DOCKER_SOCKET ?? "/var/run/docker.sock" };
const root = process.env.GUARD_DIR ?? "/run/nocap-guard";

for (const [name, rule] of [
  ["panel", panelRule],
  ["proxy", proxyRule],
] as const) {
  const path = join(root, name, "docker.sock");
  rmSync(path, { force: true });
  const guard = createGuard({
    rule,
    daemon,
    log: (line) => console.warn(`[${name}] ${line}`),
  });
  guard.listen(path, () => {
    // Who can reach it is decided by which container mounts the folder.
    chmodSync(path, 0o666);
    console.log(`Docker guard for the ${name} is ready`);
  });
}

process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));
