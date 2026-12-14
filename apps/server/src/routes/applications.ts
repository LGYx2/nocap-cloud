import { open } from "node:fs/promises";
import { and, eq, inArray } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  applications,
  databaseLinks,
  databases,
  deployments,
  domains,
  envVars,
  projects,
  sharedVars,
} from "@nocap/db";
import {
  applicationInputSchema,
  applicationUpdateSchema,
  canGoBack,
  domainInputSchema,
  domainUpdateSchema,
  envVarsSchema,
  isPublicVariable,
  type AppAction,
  type AppVar,
  type DeploymentLog,
  type Domain,
  type LinkedVariable,
} from "@nocap/shared";
import type { AppContext } from "../app";
import { audit } from "../audit";
import { secretBox } from "../crypto";
import { GO_BACK } from "../deployer";
import { repoFullName } from "../git";
import { confirmGuards, HttpError, parseBody, requireAuth } from "../http";
import { sealVariables } from "../variables";
import {
  findApplication,
  findDeployment,
  loadApplications,
  selectDeployments,
  toDeployment,
  UUID,
} from "../views";

const LOG_CHUNK = 256 * 1024;
const ACTIONS: AppAction[] = ["start", "stop", "restart"];

type IdParams = { Params: { id: string } };

export async function applicationRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db, config, runtime, deployer, git } = ctx;
  const { recent, once } = confirmGuards(db);

  const record = (
    request: FastifyRequest,
    action: string,
    targetId: string,
    metadata?: Record<string, unknown>,
  ) =>
    audit(
      db,
      {
        action,
        userId: request.user?.id,
        targetType: action.split(".")[0],
        targetId,
        metadata,
        ip: request.ip,
      },
      request.log,
    );

  /** Variables the app gets from linked databases (names only, never the URL). */
  async function linkedVariables(applicationId: string): Promise<LinkedVariable[]> {
    return db
      .select({
        linkId: databaseLinks.id,
        variable: databaseLinks.variable,
        databaseId: databases.id,
        databaseName: databases.name,
        engine: databases.engine,
      })
      .from(databaseLinks)
      .innerJoin(databases, eq(databases.id, databaseLinks.databaseId))
      .where(eq(databaseLinks.applicationId, applicationId))
      .orderBy(databaseLinks.variable);
  }

  async function projectExists(id: string) {
    if (!UUID.test(id)) throw new HttpError(404, "Project not found");
    const [row] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, id));
    if (!row) throw new HttpError(404, "Project not found");
  }

  // ---------------------------------------------------------------- applications

  app.get<IdParams>(
    "/api/projects/:id/applications",
    { preHandler: requireAuth },
    async (request) => {
      await projectExists(request.params.id);
      return { applications: await loadApplications(db, { projectId: request.params.id }) };
    },
  );

  app.get("/api/applications", { preHandler: requireAuth }, async () => ({
    applications: await loadApplications(db, {}),
  }));

  app.post<IdParams>(
    "/api/projects/:id/applications",
    { preHandler: requireAuth },
    async (request, reply) => {
      const input = parseBody(applicationInputSchema, request, reply);
      if (!input) return;
      await projectExists(request.params.id);
      if (input.source === "git" && input.gitProviderId) await git.get(input.gitProviderId);
      const [created] = await db
        .insert(applications)
        .values(
          input.source === "git"
            ? {
                projectId: request.params.id,
                name: input.name,
                buildType: "dockerfile",
                repoUrl: input.repoUrl,
                repoFullName: repoFullName(input.repoUrl),
                gitProviderId: input.gitProviderId ?? null,
                autoDeploy: input.autoDeploy,
                branch: input.branch,
                dockerfilePath: input.dockerfilePath,
                port: input.port,
              }
            : {
                projectId: request.params.id,
                name: input.name,
                buildType: "image",
                image: input.image,
                port: input.port,
              },
        )
        .returning({ id: applications.id });
      if (!created) throw new Error("Application was not created");
      await record(request, "application.created", created.id, {
        name: input.name,
        source: input.source,
      });
      // GitLab needs a webhook per project; GitHub sends pushes through the app's own webhook.
      if (input.source === "git" && input.gitProviderId && input.autoDeploy) {
        const provider = await git.get(input.gitProviderId);
        if (provider.type === "gitlab") {
          await git.gitlabAddHook(provider.id, repoFullName(input.repoUrl));
        }
      }
      return reply.code(201).send({ application: await findApplication(db, created.id) });
    },
  );

  app.get<IdParams>("/api/applications/:id", { preHandler: requireAuth }, async (request) => ({
    application: await findApplication(db, request.params.id),
  }));

  app.patch<IdParams>(
    "/api/applications/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      const input = parseBody(applicationUpdateSchema, request, reply);
      if (!input) return;
      const current = await findApplication(db, request.params.id);
      const changes: Record<string, unknown> = Object.fromEntries(
        Object.entries(input).filter(([, value]) => value !== undefined),
      );
      if (input.repoUrl) changes.repoFullName = repoFullName(input.repoUrl);
      if (Object.keys(changes).length > 0) {
        await db.update(applications).set(changes).where(eq(applications.id, current.id));
        await record(request, "application.updated", current.id, {
          name: current.name,
          fields: Object.keys(changes),
        });
      }
      return { application: await findApplication(db, current.id) };
    },
  );

  app.delete<IdParams>(
    "/api/applications/:id",
    { preHandler: [requireAuth, once] },
    async (request, reply) => {
      const current = await findApplication(db, request.params.id);
      if (current.status === "building") {
        throw new HttpError(409, "Wait for the deployment to finish before deleting the app.");
      }
      const containers = await runtime.containers(current.id).catch(() => []);
      for (const container of containers) await runtime.remove(container.id).catch(() => undefined);
      await db.delete(applications).where(eq(applications.id, current.id));
      await ctx.domains.write();
      await ctx.logs.forget(current.id);
      await record(request, "application.deleted", current.id, { name: current.name });
      return reply.code(204).send();
    },
  );

  // ---------------------------------------------------------------- deployments

  async function notDeploying(applicationId: string): Promise<void> {
    const [active] = await db
      .select({ id: deployments.id })
      .from(deployments)
      .where(
        and(
          eq(deployments.applicationId, applicationId),
          inArray(deployments.status, ["queued", "building"]),
        ),
      );
    if (active) throw new HttpError(409, "A deployment of this app is already in progress.");
  }

  app.post<IdParams>(
    "/api/applications/:id/deploy",
    { preHandler: requireAuth, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const current = await findApplication(db, request.params.id);
      await notDeploying(current.id);
      const id = await deployer.enqueue(current.id, current.lastDeployment ? "redeploy" : "manual");
      await record(request, "deployment.created", id, {
        name: current.name,
        application: current.id,
      });
      return reply.code(202).send({ deployment: await findDeployment(db, id) });
    },
  );

  app.post<IdParams>(
    "/api/deployments/:id/go-back",
    { preHandler: requireAuth, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const version = await findDeployment(db, request.params.id);
      const current = await findApplication(db, version.applicationId);
      await notDeploying(current.id);
      const [live] = await db
        .select({ imageTag: deployments.imageTag })
        .from(deployments)
        .where(and(eq(deployments.applicationId, current.id), eq(deployments.status, "running")));
      if (!canGoBack(version, live)) {
        throw new HttpError(409, "Only a version that was live before can be used again.");
      }
      // An image from a registry is pulled again. One built here has to be here still.
      if (current.source === "git" && !(await runtime.hasImage(version.imageTag ?? ""))) {
        throw new HttpError(409, "That version is no longer on the server.");
      }
      const id = await deployer.enqueue(current.id, GO_BACK, version);
      await record(request, "deployment.went_back", id, {
        name: current.name,
        application: current.id,
      });
      return reply.code(202).send({ deployment: await findDeployment(db, id) });
    },
  );

  app.get<IdParams & { Querystring: { limit?: string } }>(
    "/api/applications/:id/deployments",
    { preHandler: requireAuth },
    async (request) => {
      const current = await findApplication(db, request.params.id);
      const rows = await selectDeployments(db)
        .where(eq(deployments.applicationId, current.id))
        .limit(50);
      return { deployments: rows.map(toDeployment) };
    },
  );

  app.get<{ Querystring: { limit?: string } }>(
    "/api/deployments",
    { preHandler: requireAuth },
    async (request) => {
      const limit = Math.min(Math.max(Number(request.query.limit) || 30, 1), 100);
      const rows = await selectDeployments(db).limit(limit);
      return { deployments: rows.map(toDeployment) };
    },
  );

  app.get<IdParams>("/api/deployments/:id", { preHandler: requireAuth }, async (request) => ({
    deployment: await findDeployment(db, request.params.id),
  }));

  app.get<IdParams & { Querystring: { offset?: string } }>(
    "/api/deployments/:id/logs",
    { preHandler: requireAuth },
    async (request): Promise<DeploymentLog> => {
      const deployment = await findDeployment(db, request.params.id);
      const offset = Math.max(Number(request.query.offset) || 0, 0);
      const done = !["queued", "building"].includes(deployment.status);
      let handle;
      try {
        handle = await open(deployer.logPath(deployment.id), "r");
      } catch {
        return { text: "", next: offset, done };
      }
      try {
        const buffer = Buffer.alloc(LOG_CHUNK);
        const { bytesRead } = await handle.read(buffer, 0, LOG_CHUNK, offset);
        // Stop at the last full line, so a multi-byte character is never cut in half.
        let end = bytesRead;
        if (bytesRead === LOG_CHUNK) end = buffer.lastIndexOf(10, bytesRead - 1) + 1 || bytesRead;
        const more = bytesRead === LOG_CHUNK;
        return {
          text: buffer.subarray(0, end).toString("utf8"),
          next: offset + end,
          done: done && !more,
        };
      } finally {
        await handle.close();
      }
    },
  );

  // ---------------------------------------------------------------- running app

  app.post<{ Params: { id: string; action: string } }>(
    "/api/applications/:id/actions/:action",
    { preHandler: requireAuth },
    async (request) => {
      const action = request.params.action as AppAction;
      if (!ACTIONS.includes(action)) throw new HttpError(404, "Unknown action");
      const current = await findApplication(db, request.params.id);
      const containers = await runtime.containers(current.id).catch(() => {
        throw new HttpError(503, "Docker is not reachable on this server.");
      });
      if (containers.length === 0) throw new HttpError(409, "Deploy the app first.");
      for (const container of containers) await runtime.action(container.id, action);
      await db
        .update(applications)
        .set({ status: action === "stop" ? "stopped" : "running" })
        .where(eq(applications.id, current.id));
      await record(request, `application.${action}`, current.id, { name: current.name });
      return { application: await findApplication(db, current.id) };
    },
  );

  app.get<IdParams & { Querystring: { tail?: string } }>(
    "/api/applications/:id/logs",
    { preHandler: requireAuth },
    async (request) => {
      const current = await findApplication(db, request.params.id);
      const tail = Math.min(Math.max(Number(request.query.tail) || 200, 10), 2000);
      const containers = await runtime.containers(current.id).catch(() => []);
      const live = containers.find((c) => c.running) ?? containers[0];
      if (!live) return { logs: "", running: false };
      return { logs: await runtime.logs(live.id, tail).catch(() => ""), running: live.running };
    },
  );

  // ---------------------------------------------------------------- domains

  app.get<IdParams>(
    "/api/applications/:id/domains",
    { preHandler: requireAuth },
    async (request) => {
      const current = await findApplication(db, request.params.id);
      const rows = await db
        .select()
        .from(domains)
        .where(eq(domains.applicationId, current.id))
        .orderBy(domains.createdAt);
      return { domains: rows.map(toDomain) };
    },
  );

  app.post<IdParams>(
    "/api/applications/:id/domains",
    { preHandler: requireAuth },
    async (request, reply) => {
      const input = parseBody(domainInputSchema, request, reply);
      if (!input) return;
      const current = await findApplication(db, request.params.id);
      if ((await git.panelHosts()).includes(input.hostname)) {
        return reply.code(400).send({
          error: "Check the highlighted fields",
          fields: { hostname: "This is the panel's own domain" },
        });
      }
      const names = [input.hostname];
      if (input.www && !input.hostname.startsWith("www.")) names.push(`www.${input.hostname}`);
      const [taken] = await db
        .select({ hostname: domains.hostname })
        .from(domains)
        .where(inArray(domains.hostname, names));
      if (taken) {
        const it = taken.hostname === input.hostname ? "This domain" : taken.hostname;
        return reply.code(400).send({
          error: "Check the highlighted fields",
          fields: { hostname: `${it} is already used by an app` },
        });
      }
      const rows = await db
        .insert(domains)
        .values(
          names.map((hostname, n) => ({
            ...{ applicationId: current.id, hostname },
            redirectTo: n > 0 ? input.hostname : null,
          })),
        )
        .returning();
      const [row] = rows;
      if (!row) throw new Error("Domain was not created");
      for (const { id, hostname } of rows)
        await record(request, "domain.created", id, { hostname });
      await ctx.domains.write();
      const [checked = row] = await Promise.all(rows.map((each) => ctx.domains.check(each)));
      return reply.code(201).send({ domain: toDomain(checked) });
    },
  );

  const findDomain = async (id: string) => {
    const [row] = UUID.test(id) ? await db.select().from(domains).where(eq(domains.id, id)) : [];
    if (!row) throw new HttpError(404, "Domain not found");
    return row;
  };

  // Looks up the DNS and the certificate again, for someone who just changed a record.
  app.post<IdParams>(
    "/api/domains/:id/check",
    { preHandler: requireAuth, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request) => {
      const row = await findDomain(request.params.id);
      ctx.certificates.forget(row.hostname);
      return { domain: toDomain(await ctx.domains.check(row)) };
    },
  );

  app.patch<IdParams>("/api/domains/:id", { preHandler: requireAuth }, async (request, reply) => {
    const input = parseBody(domainUpdateSchema, request, reply);
    if (!input) return;
    const current = await findDomain(request.params.id);
    const { redirectTo } = input;
    if (redirectTo) {
      const siblings = await db
        .select()
        .from(domains)
        .where(eq(domains.applicationId, current.applicationId));
      const target = siblings.find((d) => d.hostname === redirectTo && d.id !== current.id);
      if (!target) throw new HttpError(400, "Choose another domain of this app");
      // One step only, so a redirect can never go round in circles.
      if (target.redirectTo) throw new HttpError(400, `${redirectTo} is a redirect itself`);
      if (siblings.some((d) => d.redirectTo === current.hostname)) {
        throw new HttpError(400, "Another domain redirects to this one. Change that one first.");
      }
    }
    const [row] = await db
      .update(domains)
      .set({ redirectTo })
      .where(eq(domains.id, current.id))
      .returning();
    if (!row) throw new HttpError(404, "Domain not found");
    await ctx.domains.write();
    await record(request, "domain.updated", row.id, { hostname: row.hostname, redirectTo });
    return { domain: toDomain(row) };
  });

  app.delete<IdParams>("/api/domains/:id", { preHandler: requireAuth }, async (request, reply) => {
    const current = await findDomain(request.params.id);
    await db.delete(domains).where(eq(domains.id, current.id));
    // Domains that led here open the app themselves from now on.
    await db
      .update(domains)
      .set({ redirectTo: null })
      .where(
        and(
          eq(domains.applicationId, current.applicationId),
          eq(domains.redirectTo, current.hostname),
        ),
      );
    await ctx.domains.write();
    await record(request, "domain.deleted", current.id, { hostname: current.hostname });
    return reply.code(204).send();
  });

  // ---------------------------------------------------------------- environment

  // Names only. The values come from /env/reveal, after a confirmation.
  app.get<IdParams>("/api/applications/:id/env", { preHandler: requireAuth }, async (request) => {
    const current = await findApplication(db, request.params.id);
    const rows = await db
      .select({ key: envVars.key, build: envVars.build, run: envVars.run })
      .from(envVars)
      .where(eq(envVars.applicationId, current.id))
      .orderBy(envVars.key);
    const shared = await db
      .select({ key: sharedVars.key })
      .from(sharedVars)
      .where(eq(sharedVars.projectId, current.projectId))
      .orderBy(sharedVars.key);
    return {
      vars: rows.map((row): AppVar => ({ ...row, value: null })),
      linked: await linkedVariables(current.id),
      shared: shared.map((row) => row.key),
    };
  });

  app.post<IdParams>(
    "/api/applications/:id/env/reveal",
    { preHandler: [requireAuth, recent] },
    async (request) => {
      const current = await findApplication(db, request.params.id);
      const rows = await db
        .select()
        .from(envVars)
        .where(eq(envVars.applicationId, current.id))
        .orderBy(envVars.key);
      await record(request, "env.viewed", current.id, { name: current.name });
      if (rows.length === 0) return { vars: [] };
      const box = secretBox(config.NOCAP_SECRET);
      return { vars: rows.map((row) => ({ key: row.key, value: box.open(row.valueEnc) })) };
    },
  );

  app.put<IdParams>(
    "/api/applications/:id/env",
    { preHandler: requireAuth },
    async (request, reply) => {
      const input = parseBody(envVarsSchema, request, reply);
      if (!input) return;
      const current = await findApplication(db, request.params.id);
      const linked = new Set((await linkedVariables(current.id)).map((link) => link.variable));
      const clash = input.vars.find((v) => linked.has(v.key));
      if (clash) {
        return reply.code(400).send({
          error: `${clash.key} comes from a linked database. Unlink it first or use another name.`,
        });
      }
      const vars = input.vars.map((v) => ({
        ...v,
        // Where it is available does not matter for an image that is built somewhere else.
        build: current.source === "git" && (v.build ?? isPublicVariable(v.key)),
        run: current.source !== "git" || (v.run ?? true),
      }));
      const nowhere = vars.find((v) => !v.build && !v.run);
      if (nowhere) {
        throw new HttpError(400, `Choose Build, Running app or both for ${nowhere.key}.`);
      }
      await recent(request);
      const box = secretBox(config.NOCAP_SECRET);
      await db.transaction(async (tx) => {
        const saved = await tx.select().from(envVars).where(eq(envVars.applicationId, current.id));
        const values = sealVariables(vars, saved, box);
        await tx.delete(envVars).where(eq(envVars.applicationId, current.id));
        if (values.length > 0) {
          await tx.insert(envVars).values(
            values.map((value, i) => ({
              ...value,
              applicationId: current.id,
              build: vars[i]?.build,
              run: vars[i]?.run,
            })),
          );
        }
      });
      await record(request, "env.updated", current.id, {
        name: current.name,
        keys: input.vars.map((v) => v.key),
      });
      return {
        vars: vars.map(({ key, build, run }): AppVar => ({ key, value: null, build, run })),
      };
    },
  );
}

function toDomain(row: typeof domains.$inferSelect): Domain {
  return {
    id: row.id,
    applicationId: row.applicationId,
    hostname: row.hostname,
    https: row.https,
    redirectTo: row.redirectTo,
    checkedAt: row.checkedAt?.toISOString() ?? null,
    pointsHere: row.pointsHere,
    pointsTo: row.pointsTo,
    ipv6: row.ipv6,
    hasCertificate: row.hasCertificate,
    createdAt: row.createdAt.toISOString(),
  };
}
