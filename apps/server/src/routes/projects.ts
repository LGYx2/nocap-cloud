import { and, countDistinct, desc, eq, getTableColumns } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  applications,
  databaseLinks,
  databases,
  domains,
  envVars,
  projects,
  sharedVars,
  type Database,
} from "@nocap/db";
import {
  envVarsSchema,
  projectInputSchema,
  projectUpdateSchema,
  type Project,
  type SharedVar,
} from "@nocap/shared";
import { audit } from "../audit";
import { secretBox } from "../crypto";
import { confirmGuards, HttpError, parseBody, requireAuth } from "../http";
import { projectNetwork } from "../runtime";
import { sealVariables } from "../variables";
import type { AppContext } from "../app";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ProjectRow = typeof projects.$inferSelect & {
  applicationCount: number;
  databaseCount: number;
  waitingDomains: number;
};

function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    applicationCount: row.applicationCount,
    databaseCount: row.databaseCount,
    waitingDomains: row.waitingDomains,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Projects with the number of applications and databases in each, newest first. */
function selectProjects(db: Database) {
  return db
    .select({
      ...getTableColumns(projects),
      applicationCount: countDistinct(applications.id),
      databaseCount: countDistinct(databases.id),
      waitingDomains: countDistinct(domains.id),
    })
    .from(projects)
    .leftJoin(applications, eq(applications.projectId, projects.id))
    .leftJoin(databases, eq(databases.projectId, projects.id))
    .leftJoin(
      domains,
      and(eq(domains.applicationId, applications.id), eq(domains.pointsHere, false)),
    )
    .groupBy(projects.id)
    .orderBy(desc(projects.createdAt));
}

async function findProject(db: Database, id: string): Promise<Project> {
  if (!UUID.test(id)) throw new HttpError(404, "Project not found");
  const [row] = await selectProjects(db).where(eq(projects.id, id));
  if (!row) throw new HttpError(404, "Project not found");
  return toProject(row);
}

export async function projectRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db, config, runtime, databases: service } = ctx;

  app.get("/api/projects", { preHandler: requireAuth }, async () => {
    const rows = await selectProjects(db);
    return { projects: rows.map(toProject) };
  });

  app.post("/api/projects", { preHandler: requireAuth }, async (request, reply) => {
    const input = parseBody(projectInputSchema, request, reply);
    if (!input) return;
    const [created] = await db
      .insert(projects)
      .values({ name: input.name, description: input.description })
      .returning({ id: projects.id });
    if (!created) throw new Error("Project was not created");
    await audit(
      db,
      {
        action: "project.created",
        userId: request.user?.id,
        targetType: "project",
        targetId: created.id,
        metadata: { name: input.name },
        ip: request.ip,
      },
      request.log,
    );
    return reply.code(201).send({ project: await findProject(db, created.id) });
  });

  app.get<{ Params: { id: string } }>(
    "/api/projects/:id",
    { preHandler: requireAuth },
    async (request) => ({ project: await findProject(db, request.params.id) }),
  );

  app.patch<{ Params: { id: string } }>(
    "/api/projects/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      const input = parseBody(projectUpdateSchema, request, reply);
      if (!input) return;
      const current = await findProject(db, request.params.id);
      const changes: Partial<typeof projects.$inferInsert> = {};
      if (input.name !== undefined) changes.name = input.name;
      if (input.description !== undefined) changes.description = input.description;
      if (Object.keys(changes).length > 0) {
        await db.update(projects).set(changes).where(eq(projects.id, current.id));
        await audit(
          db,
          {
            action: "project.updated",
            userId: request.user?.id,
            targetType: "project",
            targetId: current.id,
            metadata: { name: current.name },
            ip: request.ip,
          },
          request.log,
        );
      }
      return { project: await findProject(db, current.id) };
    },
  );

  // ---------------------------------------------------------------- shared variables

  const { recent } = confirmGuards(db);

  /** Names only, like an app's own variables, with the apps that get each one. */
  async function sharedVariables(projectId: string): Promise<SharedVar[]> {
    const rows = await db
      .select({ key: sharedVars.key })
      .from(sharedVars)
      .where(eq(sharedVars.projectId, projectId))
      .orderBy(sharedVars.key);
    const apps = await db
      .select({ id: applications.id, name: applications.name })
      .from(applications)
      .where(eq(applications.projectId, projectId))
      .orderBy(applications.name);
    const own = await db
      .select({ app: envVars.applicationId, key: envVars.key })
      .from(envVars)
      .innerJoin(applications, eq(applications.id, envVars.applicationId))
      .where(eq(applications.projectId, projectId));
    const linked = await db
      .select({ app: databaseLinks.applicationId, key: databaseLinks.variable })
      .from(databaseLinks)
      .innerJoin(applications, eq(applications.id, databaseLinks.applicationId))
      .where(eq(applications.projectId, projectId));
    const taken = new Set([...own, ...linked].map((row) => `${row.app} ${row.key}`));
    return rows.map(({ key }) => ({
      key,
      value: null,
      usedBy: apps.filter((a) => !taken.has(`${a.id} ${key}`)).map((a) => a.name),
    }));
  }

  const note = (request: FastifyRequest, action: string, project: Project, keys?: string[]) =>
    audit(
      db,
      {
        action,
        userId: request.user?.id,
        targetType: "project",
        targetId: project.id,
        metadata: { name: project.name, keys },
        ip: request.ip,
      },
      request.log,
    );

  app.get<{ Params: { id: string } }>(
    "/api/projects/:id/variables",
    { preHandler: requireAuth },
    async (request) => {
      const current = await findProject(db, request.params.id);
      return { vars: await sharedVariables(current.id) };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/projects/:id/variables/reveal",
    { preHandler: [requireAuth, recent] },
    async (request) => {
      const current = await findProject(db, request.params.id);
      const rows = await db
        .select()
        .from(sharedVars)
        .where(eq(sharedVars.projectId, current.id))
        .orderBy(sharedVars.key);
      await note(request, "shared_vars.viewed", current);
      if (rows.length === 0) return { vars: [] };
      const box = secretBox(config.NOCAP_SECRET);
      return { vars: rows.map((row) => ({ key: row.key, value: box.open(row.valueEnc) })) };
    },
  );

  app.put<{ Params: { id: string } }>(
    "/api/projects/:id/variables",
    { preHandler: requireAuth },
    async (request, reply) => {
      const input = parseBody(envVarsSchema, request, reply);
      if (!input) return;
      const current = await findProject(db, request.params.id);
      await recent(request);
      const box = secretBox(config.NOCAP_SECRET);
      await db.transaction(async (tx) => {
        const saved = await tx
          .select()
          .from(sharedVars)
          .where(eq(sharedVars.projectId, current.id));
        const values = sealVariables(input.vars, saved, box);
        await tx.delete(sharedVars).where(eq(sharedVars.projectId, current.id));
        if (values.length > 0) {
          await tx
            .insert(sharedVars)
            .values(values.map((value) => ({ ...value, projectId: current.id })));
        }
      });
      await note(
        request,
        "shared_vars.updated",
        current,
        input.vars.map((v) => v.key),
      );
      return { vars: await sharedVariables(current.id) };
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/projects/:id",
    { preHandler: [requireAuth, confirmGuards(db).once] },
    async (request, reply) => {
      const current = await findProject(db, request.params.id);
      const apps = await db
        .select({ id: applications.id, status: applications.status })
        .from(applications)
        .where(eq(applications.projectId, current.id));
      if (apps.some((a) => a.status === "building")) {
        throw new HttpError(409, "Wait for running deployments to finish first.");
      }
      const dbs = await db
        .select({ id: databases.id, status: databases.status })
        .from(databases)
        .where(eq(databases.projectId, current.id));
      if (dbs.some((d) => d.status === "starting")) {
        throw new HttpError(409, "Wait for databases to finish starting first.");
      }
      // Remove what runs on the server, not only the rows.
      for (const { id } of apps) {
        const containers = await runtime.containers(id).catch(() => []);
        for (const c of containers) await runtime.remove(c.id).catch(() => undefined);
      }
      for (const { id } of dbs) await service.destroy(id).catch(() => undefined);
      await runtime.removeNetwork(projectNetwork(current.id)).catch(() => undefined);
      await db.delete(projects).where(eq(projects.id, current.id));
      await ctx.domains.write();
      for (const { id } of [...apps, ...dbs]) await ctx.logs.forget(id);
      await audit(
        db,
        {
          action: "project.deleted",
          userId: request.user?.id,
          targetType: "project",
          targetId: current.id,
          metadata: { name: current.name },
          ip: request.ip,
        },
        request.log,
      );
      return reply.code(204).send();
    },
  );
}
