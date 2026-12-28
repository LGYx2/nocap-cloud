import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import type { Application, ContainerUsage, ManagedDatabase } from "@nocap/shared";
import { STACKS } from "@nocap/shared/catalog";
import { type ReactNode, useState } from "react";
import { BrandIcon, ServiceIcon } from "../components/brand";
import { DatabaseForm, EngineMark, engineLabel, versionLabel } from "../components/database";
import { Dialog } from "../components/dialog";
import { DomainLink } from "../components/domains";
import {
  BoxIcon,
  CpuIcon,
  DatabaseIcon,
  GitBranchIcon,
  GlobeIcon,
  ImageIcon,
  MemoryIcon,
  PlusIcon,
  ServerIcon,
} from "../components/icons";
import { percent } from "../components/metrics";
import { StatusText } from "../components/status";
import { Alert, Button } from "../components/ui";
import { formatBytes, plural, timeAgo } from "../lib/format";
import {
  projectApplicationsQuery,
  projectDatabasesQuery,
  projectQuery,
  projectUsageQuery,
} from "../queries";
import { ApplicationForm } from "./ApplicationForm";
import { Page } from "./AppShell";

/**
 * Everything that runs in the project in one place: apps and databases, their status, live CPU
 * and memory, and which app uses which database.
 */
export function ProjectPage() {
  const { projectId } = useParams({ from: "/app/projects/$projectId" });
  const navigate = useNavigate();
  const { data: project, error } = useQuery(projectQuery(projectId));
  const { data: apps = [], isPending: loadingApps } = useQuery(projectApplicationsQuery(projectId));
  const { data: databases = [], isPending: loadingDbs } = useQuery(
    projectDatabasesQuery(projectId),
  );
  const [adding, setAdding] = useState<"app" | "database" | null>(null);
  const hasServices = apps.length + databases.length > 0;
  const { data: usage } = useQuery({ ...projectUsageQuery(projectId), enabled: hasServices });
  const usageOf = (id: string) => (usage?.available ? usage.usage[id] : undefined);
  const crumbs = [{ label: "Services" }];

  if (error) {
    return (
      <Page crumbs={crumbs} title="Services">
        <Alert>{error.message}</Alert>
      </Page>
    );
  }

  const addApp = (
    <Button onClick={() => setAdding("app")}>
      <PlusIcon />
      New app
    </Button>
  );
  const addDatabase = (
    <Button variant="outline" onClick={() => setAdding("database")}>
      <DatabaseIcon />
      New database
    </Button>
  );

  return (
    <Page
      crumbs={crumbs}
      title="Services"
      description={
        project
          ? (project.description ??
            `Everything running in ${project.name} and what it is connected to.`)
          : " "
      }
      actions={
        <>
          {addDatabase}
          {addApp}
        </>
      }
    >
      {!project || loadingApps || loadingDbs ? (
        <div className="h-64 animate-pulse rounded-2xl bg-muted/50" aria-busy="true" />
      ) : !hasServices ? (
        <div className="flex flex-col items-center rounded-2xl border border-dashed px-6 py-14 text-center">
          <BoxIcon className="size-6 text-muted-foreground" />
          <h2 className="mt-3 text-sm font-semibold">Nothing running yet</h2>
          <p className="mt-1.5 max-w-sm text-sm text-muted-foreground">
            Add a frontend, an API or a worker from Git or a Docker image, and a database for them.
            They show up here together.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            {addDatabase}
            {addApp}
          </div>
        </div>
      ) : (
        <div className="space-y-9">
          {apps.length > 0 ? (
            <Group title="Apps" count={apps.length}>
              {apps.map((app) => (
                <AppCard
                  key={app.id}
                  app={app}
                  usage={usageOf(app.id)}
                  databases={databases.filter((db) =>
                    db.links.some((link) => link.applicationId === app.id),
                  )}
                />
              ))}
            </Group>
          ) : null}
          {databases.length > 0 ? (
            <Group title="Databases" count={databases.length}>
              {databases.map((db) => (
                <DatabaseCard key={db.id} db={db} apps={apps} usage={usageOf(db.id)} />
              ))}
            </Group>
          ) : null}
        </div>
      )}

      {project ? (
        <>
          <Dialog
            open={adding === "app"}
            onClose={() => setAdding(null)}
            title="New application"
            description={`Add an app to ${project.name}. You can deploy it right after.`}
            size="lg"
          >
            <ApplicationForm projectId={project.id} onCancel={() => setAdding(null)} />
          </Dialog>
          <Dialog
            open={adding === "database"}
            onClose={() => setAdding(null)}
            title="New database"
            description={`Add a database to ${project.name}, then link it to an app.`}
            size="lg"
          >
            <DatabaseForm
              projectId={project.id}
              onCancel={() => setAdding(null)}
              onDone={(db) => {
                setAdding(null);
                void navigate({ to: "/databases/$databaseId", params: { databaseId: db.id } });
              }}
            />
          </Dialog>
        </>
      ) : null}
    </Page>
  );
}

function Group({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-3 text-[15px] font-semibold">
        {title}
        <span className="ml-2 text-sm font-normal text-muted-foreground tabular-nums">{count}</span>
      </h2>
      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{children}</ul>
    </section>
  );
}

/** The whole card opens the service; the links inside it go where they say. */
function Card({
  icon,
  title,
  kind,
  status,
  footer,
  children,
}: {
  icon: ReactNode;
  title: ReactNode;
  kind: string;
  status: Application["status"] | ManagedDatabase["status"];
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="relative flex min-w-0 flex-col rounded-2xl border bg-card transition-colors hover:border-foreground/30">
      <div className="flex-1 p-[18px]">
        <div className="flex items-start gap-3">
          {icon}
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-[15px] font-semibold">{title}</h3>
            <p className="truncate text-[13px] text-muted-foreground">{kind}</p>
          </div>
          <StatusText status={status} className="mt-0.5" />
        </div>
        {children}
      </div>
      <div className="flex items-center gap-4 border-t px-[18px] py-3 text-[13px] text-muted-foreground tabular-nums">
        {footer}
      </div>
    </li>
  );
}

const cover = "after:absolute after:inset-0 after:rounded-2xl";
const chip =
  "relative z-10 inline-flex h-8 max-w-full items-center gap-2 rounded-lg border px-2.5 text-[13px] font-medium hover:bg-accent";
const line = "flex min-w-0 items-center gap-2.5 text-sm";

function Usage({ usage }: { usage: ContainerUsage | undefined }) {
  if (!usage) return null;
  return (
    <>
      <span
        className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap"
        title="CPU, percent of one core"
      >
        <CpuIcon className="size-3.5" />
        {percent(usage.cpu)}
      </span>
      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap" title="Memory">
        <MemoryIcon className="size-3.5" />
        {formatBytes(usage.memory)}
      </span>
    </>
  );
}

function AppCard({
  app,
  usage,
  databases,
}: {
  app: Application;
  usage: ContainerUsage | undefined;
  databases: ManagedDatabase[];
}) {
  const host = app.gitProvider?.type;
  return (
    <Card
      icon={<ServiceIcon stack={app.stack} className="size-10 bg-transparent" />}
      title={
        <Link to="/apps/$appId" params={{ appId: app.id }} className={cover}>
          {app.name}
        </Link>
      }
      kind={app.stack ? STACKS[app.stack] : app.source === "git" ? "App" : "Docker image"}
      status={app.status}
      footer={
        <>
          {app.status === "running" ? <Usage usage={usage} /> : null}
          <span className="ml-auto truncate">
            {app.lastDeployment
              ? `Deployed ${timeAgo(app.lastDeployment.createdAt)}`
              : "Never deployed"}
          </span>
        </>
      }
    >
      <div className="mt-4 space-y-2.5">
        <p className={line}>
          <GlobeIcon className="size-4 shrink-0 text-muted-foreground" />
          {app.domains[0] ? (
            <>
              <DomainLink hostname={app.domains[0]} className="relative z-10" />
              {app.domains.length > 1 ? (
                <span className="text-muted-foreground">+{app.domains.length - 1}</span>
              ) : null}
            </>
          ) : (
            <span className="text-muted-foreground">No domain, internal only</span>
          )}
        </p>
        <p className={line}>
          {app.source === "image" ? (
            <ImageIcon className="size-4 shrink-0 text-muted-foreground" />
          ) : host ? (
            <BrandIcon name={host} />
          ) : (
            <GitBranchIcon className="size-4 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate text-muted-foreground">
            {app.source === "image" ? (
              <span className="font-mono text-xs">{app.image}</span>
            ) : (
              <>
                {app.repoUrl?.replace(/^https:\/\/[^/]+\//, "").replace(/\.git$/, "")},{" "}
                <span className="font-mono text-xs">{app.branch}</span>
              </>
            )}
          </span>
        </p>
      </div>
      <p className="mt-4 text-[13px] text-muted-foreground">Uses</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {databases.length === 0 ? (
          <span className="text-sm text-muted-foreground">Nothing connected</span>
        ) : (
          databases.map((db) => (
            <Link
              key={db.id}
              to="/databases/$databaseId"
              params={{ databaseId: db.id }}
              className={chip}
            >
              <BrandIcon name={db.engine} />
              <span className="truncate">{db.name}</span>
            </Link>
          ))
        )}
      </div>
    </Card>
  );
}

function DatabaseCard({
  db,
  apps,
  usage,
}: {
  db: ManagedDatabase;
  apps: Application[];
  usage: ContainerUsage | undefined;
}) {
  const users = apps.filter((app) => db.links.some((link) => link.applicationId === app.id));
  const variables = [...new Set(db.links.map((link) => link.variable))];
  return (
    <Card
      icon={<EngineMark engine={db.engine} className="size-10 bg-transparent" />}
      title={
        <Link to="/databases/$databaseId" params={{ databaseId: db.id }} className={cover}>
          {db.name}
        </Link>
      }
      kind={`${engineLabel(db.engine)} ${versionLabel(db.version)}`}
      status={db.status}
      footer={
        <>
          {db.status === "running" ? <Usage usage={usage} /> : null}
          <span className="ml-auto truncate font-mono text-xs">
            {variables.length > 1
              ? plural(variables.length, "variable")
              : (variables[0] ?? "Not linked")}
          </span>
        </>
      }
    >
      <p className={`mt-4 ${line}`}>
        <ServerIcon className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate font-mono text-xs">
          {db.host}:{db.port}
        </span>
      </p>
      <p className="mt-4 text-[13px] text-muted-foreground">Used by</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {users.length === 0 ? (
          <span className="text-sm text-muted-foreground">No app yet</span>
        ) : (
          users.map((app) => (
            <Link key={app.id} to="/apps/$appId" params={{ appId: app.id }} className={chip}>
              {app.stack ? <BrandIcon name={app.stack} /> : <BoxIcon />}
              <span className="truncate">{app.name}</span>
            </Link>
          ))
        )}
      </div>
    </Card>
  );
}
