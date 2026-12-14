import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { MonitoredService, Overview } from "@nocap/shared";
import type { ReactNode } from "react";
import { BrandIcon } from "../components/brand";
import { DeploymentRow } from "../components/deployment-row";
import {
  AlertIcon,
  ArrowRightIcon,
  BoxIcon,
  CpuIcon,
  MemoryIcon,
  PlusIcon,
} from "../components/icons";
import { percent } from "../components/metrics";
import { Meter, StatusText } from "../components/status";
import { Alert, buttonLink, cn } from "../components/ui";
import { UpdateNotice } from "../components/update-notice";
import { formatBytes, formatUptime, plural, timeAgo } from "../lib/format";
import { databasesQuery, monitoringQuery, overviewQuery } from "../queries";
import { Page } from "./AppShell";

type Status = Parameters<typeof StatusText>[0]["status"];

function Card({
  title,
  subtitle,
  action,
  children,
  className,
}: {
  title?: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-2xl border bg-card p-5", className)}>
      {title ? (
        <div className="flex items-start justify-between gap-3 pb-4">
          <div>
            <h2 className="text-sm font-semibold">{title}</h2>
            {subtitle ? <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p> : null}
          </div>
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** Deployments per day as bars; the failed part of each day is drawn in red. */
function ActivityChart({ activity }: { activity: Overview["activity"] }) {
  const max = Math.max(1, ...activity.map((d) => d.total));
  const total = activity.reduce((sum, d) => sum + d.total, 0);
  const failed = activity.reduce((sum, d) => sum + d.failed, 0);
  const label = (date: string) =>
    new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return (
    <div>
      <div
        className="flex h-24 items-end gap-1 border-b"
        role="img"
        aria-label={`${total} deployments in the last 14 days, ${failed} failed`}
      >
        {activity.map((d) => {
          const height = (d.total / max) * 100;
          const failedShare = d.total ? (d.failed / d.total) * 100 : 0;
          return (
            <div key={d.date} className="group relative flex h-full flex-1 flex-col justify-end">
              <div
                className="flex w-full flex-col justify-end overflow-hidden rounded-t-[3px] bg-live"
                style={{
                  height: `${height}%`,
                }}
              >
                {d.failed ? (
                  <div className="w-full bg-destructive" style={{ height: `${failedShare}%` }} />
                ) : null}
              </div>
              <span className="pointer-events-none absolute -top-8 left-1/2 z-10 hidden -translate-x-1/2 rounded-lg border bg-background px-2 py-1 text-xs whitespace-nowrap shadow-sm group-hover:block">
                {label(d.date)}: {d.total}
                {d.failed ? `, ${d.failed} failed` : ""}
              </span>
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex justify-between text-[13px] text-muted-foreground">
        <span>{activity[0] ? label(activity[0].date) : ""}</span>
        <span>Today</span>
      </div>
      <p className="mt-3 text-[13px] text-muted-foreground tabular-nums">
        {plural(total, "deployment")}
        {failed ? `, ${failed} failed` : ""}
      </p>
    </div>
  );
}

/** One number in the summary strip. */
function Stat({
  label,
  value,
  detail,
  to,
  bad,
  className,
}: {
  label: string;
  value: ReactNode;
  detail: string;
  to: "/projects" | "/databases" | "/deployments" | "/monitoring";
  bad?: boolean;
  className?: string;
}) {
  return (
    <Link
      to={to}
      className={cn(
        "flex min-w-0 flex-col gap-0.5 bg-card px-5 py-4 transition-colors hover:bg-accent",
        className,
      )}
    >
      <span className="text-[13px] text-muted-foreground">{label}</span>
      <span className={cn("text-2xl font-semibold tabular-nums", bad && "text-destructive")}>
        {value}
      </span>
      <span className="truncate text-[13px] text-muted-foreground">{detail}</span>
    </Link>
  );
}

const seeAll = cn(buttonLink, "shrink-0");

/** The running apps and databases that use the most memory. */
function Busiest({ services }: { services: MonitoredService[] }) {
  if (services.length === 0) {
    return (
      <div className="flex flex-col items-center border-t px-6 py-8 text-center">
        <BoxIcon className="size-6 text-muted-foreground" />
        <p className="mt-3 text-sm font-medium">Nothing running yet</p>
        <p className="mt-1 max-w-xs text-sm text-muted-foreground">
          Create a project, then add an app from Git or a Docker image and a database for it.
        </p>
      </div>
    );
  }
  const list = [...services].sort((a, b) => (b.memory ?? -1) - (a.memory ?? -1)).slice(0, 5);
  return (
    <ul className="-mb-2 divide-y border-t">
      {list.map((service) => {
        const brand = service.engine ?? service.stack;
        return (
          <li key={service.id}>
            <Link
              {...(service.kind === "app"
                ? { to: "/apps/$appId", params: { appId: service.id } }
                : { to: "/databases/$databaseId", params: { databaseId: service.id } })}
              className="group flex flex-wrap items-center gap-x-3.5 gap-y-1 py-3"
            >
              {brand ? (
                <BrandIcon name={brand} className="size-[22px]" />
              ) : (
                <BoxIcon className="size-[22px] text-muted-foreground" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium group-hover:underline">
                  {service.name}
                </span>
                <span className="block truncate text-[13px] text-muted-foreground">
                  {service.projectName}
                </span>
              </span>
              {service.cpu != null && service.memory != null ? (
                <span className="flex gap-4 text-[13px] text-muted-foreground tabular-nums max-sm:order-last max-sm:w-full max-sm:pl-9">
                  <span className="inline-flex items-center gap-1.5 sm:w-14" title="CPU">
                    <CpuIcon className="size-3.5" />
                    {percent(service.cpu)}
                  </span>
                  <span className="inline-flex items-center gap-1.5 sm:w-18" title="Memory">
                    <MemoryIcon className="size-3.5" />
                    {formatBytes(service.memory)}
                  </span>
                </span>
              ) : null}
              <StatusText status={service.status as Status} className="sm:w-24" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function DashboardPage() {
  const { data, error, isPending } = useQuery(overviewQuery);
  const { data: monitoring } = useQuery(monitoringQuery("1h"));
  const { data: databases } = useQuery(databasesQuery);
  const dbRunning = databases?.filter((db) => db.status === "running").length;
  const trouble = data
    ? [
        data.counts.incidents ? plural(data.counts.incidents, "open incident") : null,
        data.counts.failed ? `${plural(data.counts.failed, "app")} with a failed deployment` : null,
      ].filter(Boolean)
    : [];

  return (
    <Page
      crumbs={[{ label: "Dashboard" }]}
      title="Dashboard"
      description={
        data
          ? `${data.server.hostname}, up ${formatUptime(data.server.uptime)}. ${
              data.docker.available
                ? `Docker ${data.docker.version ?? ""} is running ${plural(data.docker.containersRunning, "container")}.`
                : "Docker is not reachable."
            }`
          : " "
      }
      actions={
        <Link
          to="/projects"
          className="inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
        >
          <PlusIcon />
          New app
        </Link>
      }
    >
      {error ? (
        <div className="mb-5">
          <Alert>{error.message}</Alert>
        </div>
      ) : null}
      <UpdateNotice className="mb-5" />

      {isPending || !data ? (
        error ? null : (
          <div className="grid gap-5" aria-busy="true">
            <div className="h-28 animate-pulse rounded-2xl border bg-muted/50" />
            <div className="h-80 animate-pulse rounded-2xl border bg-muted/50" />
          </div>
        )
      ) : (
        <div className="space-y-5">
          {/* Shown only when something needs a look */}
          {trouble.length ? (
            <Link
              to={data.counts.incidents ? "/monitoring" : "/deployments"}
              className="flex items-center gap-3 rounded-2xl border border-destructive px-5 py-4 text-sm transition-colors hover:bg-destructive/5"
            >
              <AlertIcon className="size-[18px] shrink-0 text-destructive" />
              <span className="flex-1 font-medium">{trouble.join(" and ")}</span>
              <span className="inline-flex shrink-0 items-center gap-1.5 font-medium">
                Look
                <ArrowRightIcon className="size-3.5" />
              </span>
            </Link>
          ) : null}

          <section className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border bg-border sm:grid-cols-5">
            <Stat
              label="Apps"
              value={data.counts.applications}
              detail={runningOf(data.counts.running, data.counts.applications)}
              to="/projects"
            />
            <Stat
              label="Databases"
              value={data.counts.databases}
              detail={dbRunning === undefined ? "…" : runningOf(dbRunning, data.counts.databases)}
              to="/databases"
            />
            <Stat
              label="Deploys today"
              value={data.deploymentsToday}
              detail={
                data.recentDeployments[0]
                  ? `last ${timeAgo(data.recentDeployments[0].createdAt)}`
                  : "none yet"
              }
              to="/deployments"
            />
            <Stat
              label="Open incidents"
              value={data.counts.incidents}
              detail={data.counts.incidents ? "needs a look" : "everything answers"}
              to="/monitoring"
              bad={data.counts.incidents > 0}
            />
            <Stat
              label="Projects"
              value={data.counts.projects}
              detail="groups of services"
              to="/projects"
              className="max-sm:col-span-2"
            />
          </section>

          <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-4">
            <div className="min-w-0 space-y-5 lg:col-span-3">
              <Card
                title="Busiest services"
                subtitle="The five that use the most memory now."
                action={
                  <Link to="/monitoring" className={seeAll}>
                    See all
                  </Link>
                }
              >
                {monitoring ? (
                  <Busiest services={monitoring.services} />
                ) : (
                  <div className="h-64 animate-pulse rounded-lg bg-muted/50" />
                )}
              </Card>
              <Card
                title="Recent deployments"
                action={
                  <Link to="/deployments" className={seeAll}>
                    See all
                  </Link>
                }
              >
                {data.recentDeployments.length === 0 ? (
                  <p className="border-t pt-4 text-sm text-muted-foreground">
                    No deployments yet. Create a project, add an app and deploy it.
                  </p>
                ) : (
                  <ul className="-mb-2 divide-y border-t">
                    {data.recentDeployments.slice(0, 5).map((deployment) => (
                      <li key={deployment.id}>
                        <DeploymentRow deployment={deployment} />
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>

            <div className="min-w-0 space-y-5">
              <Card
                title="Server"
                subtitle={`${data.server.platform}, ${plural(data.server.cpus, "core")}`}
              >
                <div className="space-y-5">
                  <Meter
                    label="CPU"
                    value={data.server.load}
                    detail={`of ${plural(data.server.cpus, "core")}`}
                  />
                  <Meter
                    label="Memory"
                    value={data.server.memory.used / data.server.memory.total}
                    detail={`${formatBytes(data.server.memory.used)} of ${formatBytes(data.server.memory.total)}`}
                  />
                  {data.server.disk ? (
                    <Meter
                      label="Disk"
                      value={data.server.disk.used / data.server.disk.total}
                      detail={`${formatBytes(data.server.disk.used)} of ${formatBytes(data.server.disk.total)}`}
                    />
                  ) : null}
                </div>
              </Card>
              <Card title="Deployments" subtitle="Last 14 days">
                <ActivityChart activity={data.activity} />
              </Card>
            </div>
          </div>
        </div>
      )}
    </Page>
  );
}

function runningOf(running: number, total: number): string {
  if (total === 0) return "none yet";
  return running === total ? "all running" : `${running} running`;
}
