// The deploy queue. One deployment runs at a time, so builds never fight over the CPU.
//
// A deployment: clone (Git apps) or pull (image apps), build, run the release command if there is
// one, start a new container next to the old one, check that it stays up, then remove the old
// one. If the release command fails or the new container dies, the old one keeps serving, so a
// bad commit never takes the app down.
import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { and, eq, inArray, ne } from "drizzle-orm";
import { applications, deployments, domains, envVars, sharedVars, type Database } from "@nocap/db";
import { isPublicVariable } from "@nocap/shared";
import type { Config } from "./config";
import { SecretBox } from "./crypto";
import type { DatabaseService } from "./databases";
import { detectStack } from "./detect";
import type { DomainService } from "./domains";
import type { GitService } from "./git";
import type { LogStore } from "./log-store";
import { CommandError, containerName, projectNetwork, short, type Runtime } from "./runtime";

interface Logger {
  info: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
}

export interface DeployerOptions {
  db: Database;
  config: Config;
  runtime: Runtime;
  log: Logger;
  /** Gives clone access to repositories of connected Git accounts. */
  git?: GitService;
  /** Gives apps the connection URLs of their linked databases. */
  databases?: DatabaseService;
  /** Saves what the old version wrote before it is removed. */
  logs?: LogStore;
  /** Sends visitors to the new version. */
  domains?: DomainService;
  /** How long Traefik gets to follow, before the old container goes away. */
  moveMs?: number;
  /** How long a new container must stay up before traffic moves to it. */
  settleMs?: number;
}

const ACTIVE = ["queued", "building"] as const;
/** `trigger` of a deployment that runs an older version again. */
export const GO_BACK = "go_back";

export class Deployer {
  private readonly queue: string[] = [];
  private working: Promise<void> | null = null;
  private readonly settleMs: number;

  constructor(private readonly options: DeployerOptions) {
    this.settleMs = options.settleMs ?? 4000;
  }

  private get dataDir() {
    return resolve(this.options.config.DATA_DIR);
  }

  logPath(deploymentId: string) {
    return join(this.dataDir, "logs", `${deploymentId}.log`);
  }

  /** After a restart, deployments that were in progress can never finish: mark them failed. */
  async recover(): Promise<void> {
    const { db } = this.options;
    const stuck = await db
      .update(deployments)
      .set({ status: "failed", error: "Interrupted by a restart of Nocap", finishedAt: new Date() })
      .where(inArray(deployments.status, [...ACTIVE]))
      .returning({ applicationId: deployments.applicationId });
    const ids = [...new Set(stuck.map((row) => row.applicationId))];
    if (ids.length > 0) {
      await db
        .update(applications)
        .set({ status: "failed" })
        .where(and(inArray(applications.id, ids), eq(applications.status, "building")));
    }
  }

  /** Queues a deployment of the app and returns its id right away. */
  async enqueue(
    applicationId: string,
    trigger: string,
    /** The version to go back to: its image runs again, and nothing is built. */
    version?: Pick<typeof deployments.$inferSelect, "imageTag" | "commitSha" | "commitMessage">,
  ): Promise<string> {
    const { db } = this.options;
    const [row] = await db
      .insert(deployments)
      .values({
        ...{ applicationId, trigger, status: "queued" },
        imageTag: version?.imageTag,
        commitSha: version?.commitSha,
        commitMessage: version?.commitMessage,
      })
      .returning({ id: deployments.id });
    if (!row) throw new Error("Deployment was not created");
    await db
      .update(deployments)
      .set({ logPath: this.logPath(row.id) })
      .where(eq(deployments.id, row.id));
    this.queue.push(row.id);
    this.kick();
    return row.id;
  }

  private kick(): void {
    if (this.working || this.queue.length === 0) return;
    this.working = this.drain().finally(() => {
      this.working = null;
      this.kick(); // something may have been queued while the last one finished
    });
  }

  /** Resolves when the queue is empty. Used by tests and on shutdown. */
  async idle(): Promise<void> {
    while (this.working) await this.working;
  }

  private async drain(): Promise<void> {
    for (let id = this.queue.shift(); id; id = this.queue.shift()) {
      try {
        await this.deploy(id);
      } catch (err) {
        this.options.log.error({ err, deploymentId: id }, "deployment crashed");
      }
    }
  }

  private async deploy(deploymentId: string): Promise<void> {
    const { db, runtime } = this.options;
    mkdirSync(join(this.dataDir, "logs"), { recursive: true });
    const file: WriteStream = createWriteStream(this.logPath(deploymentId), { flags: "a" });
    const log = (line: string) => file.write(`${line}\n`);
    const step = (text: string) => log(`\n==> ${text}`);
    const workdir = join(this.dataDir, "builds", deploymentId);

    const [deployment] = await db
      .select()
      .from(deployments)
      .where(eq(deployments.id, deploymentId));
    const [app] = deployment
      ? await db.select().from(applications).where(eq(applications.id, deployment.applicationId))
      : [];
    if (!deployment || !app) {
      file.end();
      return;
    }

    await db
      .update(deployments)
      .set({ status: "building", startedAt: new Date() })
      .where(eq(deployments.id, deploymentId));
    await db.update(applications).set({ status: "building" }).where(eq(applications.id, app.id));

    const finish = async (status: "running" | "failed", error: string | null) => {
      await db
        .update(deployments)
        .set({ status, error, finishedAt: new Date() })
        .where(eq(deployments.id, deploymentId));
    };

    try {
      log(`Deployment ${short(deploymentId)} of ${app.name}`);

      // 1. Get the image.
      // A name set in the app wins over a shared one, and a linked database over both.
      const vars = await this.environment(app.id);
      const own = (where: "build" | "run") =>
        Object.fromEntries(vars.filter((v) => v[where]).map((v) => [v.key, v.value]));
      const shared = (await this.sharedEnvironment(app.projectId)).filter(
        ({ key }) => !vars.some((v) => v.key === key),
      );
      const linked = (await this.options.databases?.linkedEnv(app.id)) ?? {};
      const forBuild = {
        ...Object.fromEntries(
          shared
            .filter(({ key }) => isPublicVariable(key) && !(key in linked))
            .map((v) => [v.key, v.value]),
        ),
        ...own("build"),
      };

      let image: string;
      const back = deployment.trigger === GO_BACK;
      if (back) {
        if (!deployment.imageTag) throw new DeployError("That version has no image.");
        image = deployment.imageTag;
        step(`Going back to ${deployment.commitSha?.slice(0, 7) ?? image}`);
        if (app.buildType === "image") await runtime.pull(image, log);
        else log("The image is still here, so nothing is built.");
      } else if (app.buildType === "image") {
        if (!app.image) throw new DeployError("The app has no image set.");
        step(`Pulling ${app.image}`);
        await runtime.pull(app.image, log);
        image = app.image;
      } else {
        if (!app.repoUrl) throw new DeployError("The app has no repository set.");
        step(`Cloning ${app.repoUrl} (${app.branch})`);
        await rm(workdir, { recursive: true, force: true });
        let cloneUrl = app.repoUrl;
        let cloneLog = log;
        if (app.gitProviderId && this.options.git) {
          const access = await this.options.git
            .cloneUrl(app.gitProviderId, app.repoUrl)
            .catch((err: unknown) => {
              throw new DeployError(
                err instanceof Error ? err.message : "Could not get access to the repository.",
              );
            });
          cloneUrl = access.url;
          // Git can print the address in errors; never let the token reach the log.
          cloneLog = (line: string) => log(line.replaceAll(access.secret, "***"));
          log("Using the connected Git account");
        }
        const commit = await runtime.clone(cloneUrl, app.branch, workdir, cloneLog);
        log(`Commit ${commit.sha.slice(0, 7)}: ${commit.message}`);
        await db
          .update(deployments)
          .set({ commitSha: commit.sha, commitMessage: commit.message.slice(0, 300) })
          .where(eq(deployments.id, deploymentId));

        const stack = await detectStack(workdir, app.dockerfilePath).catch(() => null);
        if (stack && stack !== app.stack) {
          await db.update(applications).set({ stack }).where(eq(applications.id, app.id));
        }

        image = `nocap/${short(app.id)}:${short(deploymentId)}`;
        step(`Building ${app.dockerfilePath}`);
        if (Object.keys(forBuild).length > 0) {
          log(`Build variables: ${Object.keys(forBuild).join(", ")}`);
        }
        await runtime.build(workdir, app.dockerfilePath, image, log, forBuild);
      }
      await db.update(deployments).set({ imageTag: image }).where(eq(deployments.id, deploymentId));

      const env = { ...Object.fromEntries(shared.map((v) => [v.key, v.value])), ...own("run") };
      const used = shared.map((v) => v.key).filter((key) => !(key in linked));
      if (used.length > 0) log(`Shared variables: ${used.join(", ")}`);
      if (Object.keys(linked).length > 0) {
        log(`Linked databases: ${Object.keys(linked).join(", ")}`);
        Object.assign(env, linked);
      }

      const network = projectNetwork(app.projectId);
      await runtime.ensureNetwork(network);

      // 2. Release command (migrations), in the new image, while the old version still serves.
      if (app.releaseCommand && back) {
        log("The release command is not run. The database stays as it is.");
      } else if (app.releaseCommand) {
        step(`Running the release command: ${app.releaseCommand}`);
        await runtime
          .runOnce(
            {
              name: `nocap-${short(app.id)}-${short(deploymentId)}-release`,
              image,
              env,
              command: app.releaseCommand,
              network,
            },
            log,
          )
          .catch((err: unknown) => {
            if (!(err instanceof CommandError)) throw err;
            throw new DeployError(
              "The release command failed, so the new version was not started. Check the log above.",
            );
          });
        log("Release command finished.");
      }

      // 3. Start the new container next to the old one.
      const hosts = await db
        .select({ hostname: domains.hostname })
        .from(domains)
        .where(eq(domains.applicationId, app.id));
      const port = app.port ?? 3000;
      step(`Starting the container on port ${port}`);
      if (hosts.length > 0) log(`Domains: ${hosts.map((h) => `https://${h.hostname}`).join(", ")}`);
      else log("No domain yet: add one in Domains to reach the app from the internet.");
      log(`Environment variables: ${Object.keys(env).length}`);
      const containerId = await runtime.run(
        {
          appId: app.id,
          deploymentId,
          image,
          port,
          env,
          network,
          memoryMb: app.memoryMb,
          cpus: app.cpus,
        },
        log,
      );

      // 4. Make sure it stays up before the old one goes away.
      step("Checking that the app stays up");
      await new Promise((done) => setTimeout(done, this.settleMs));
      if (!(await runtime.isRunning(containerId))) {
        const output = await runtime.logs(containerId, 50).catch(() => "");
        if (output) {
          log("Last lines from the app:");
          for (const line of output.split("\n")) log(`  ${line}`);
        }
        await runtime.remove(containerId).catch(() => undefined);
        throw new DeployError("The app stopped right after it started. Check its logs above.");
      }

      // 5. Switch over: send visitors to the new container, then remove older ones and mark their
      // deployments as replaced.
      await db.update(deployments).set({ port }).where(eq(deployments.id, deploymentId));
      const container = containerName(app.id, deploymentId);
      try {
        await this.options.domains?.moveTo(app.id, { container, port });
      } catch (err) {
        this.options.log.error({ err, deploymentId }, "the routes could not be written");
        await runtime.remove(containerId).catch(() => undefined);
        throw new DeployError("Visitors could not be sent to the new version, so it was removed.");
      }
      if (hosts.length > 0) {
        await new Promise((done) => setTimeout(done, this.options.moveMs ?? 4000));
      }
      await this.options.logs?.collect([{ id: app.id, kind: "app" }]);
      for (const container of await runtime.containers(app.id)) {
        if (container.id !== containerId && !containerId.startsWith(container.id)) {
          await runtime.remove(container.id).catch(() => undefined);
        }
      }
      await db
        .update(deployments)
        .set({ status: "superseded" })
        .where(
          and(
            eq(deployments.applicationId, app.id),
            eq(deployments.status, "running"),
            ne(deployments.id, deploymentId),
          ),
        );
      await finish("running", null);
      await db.update(applications).set({ status: "running" }).where(eq(applications.id, app.id));
      step("Done. The app is live.");
    } catch (err) {
      const reason =
        err instanceof DeployError
          ? err.message
          : err instanceof CommandError
            ? `${err.message}. See the log for details.`
            : "Unexpected error. See the server logs.";
      if (!(err instanceof DeployError) && !(err instanceof CommandError)) {
        this.options.log.error({ err, deploymentId }, "deployment failed");
      }
      step(`Failed: ${reason}`);
      await finish("failed", reason);
      // If an older container is still serving, the app is still up.
      const stillUp = await runtime
        .containers(app.id)
        .then((list) => list.some((c) => c.running))
        .catch(() => false);
      await db
        .update(applications)
        .set({ status: stillUp ? "running" : "failed" })
        .where(eq(applications.id, app.id));
    } finally {
      await rm(workdir, { recursive: true, force: true }).catch(() => undefined);
      await new Promise((done) => file.end(done));
    }
  }

  private async environment(applicationId: string) {
    return this.openAll(
      await this.options.db
        .select({
          key: envVars.key,
          valueEnc: envVars.valueEnc,
          build: envVars.build,
          run: envVars.run,
        })
        .from(envVars)
        .where(eq(envVars.applicationId, applicationId)),
    );
  }

  private async sharedEnvironment(projectId: string) {
    return this.openAll(
      await this.options.db
        .select({ key: sharedVars.key, valueEnc: sharedVars.valueEnc })
        .from(sharedVars)
        .where(eq(sharedVars.projectId, projectId)),
    );
  }

  /** The same rows with their values, opened with the master key. */
  private openAll<T extends { valueEnc: string }>(rows: T[]): Array<T & { value: string }> {
    const { config } = this.options;
    if (rows.length === 0) return [];
    if (!config.NOCAP_SECRET) throw new DeployError("NOCAP_SECRET is not set on the server.");
    const box = new SecretBox(config.NOCAP_SECRET);
    return rows.map((row) => ({ ...row, value: box.open(row.valueEnc) }));
  }
}

/** A failure with a message that is safe and useful to show in the panel. */
class DeployError extends Error {}
