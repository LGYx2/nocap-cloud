import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { Incident, MonitoredService, MonitorRange } from "@nocap/shared";
import { useState } from "react";
import { BrandIcon } from "../components/brand";
import { LineChart, Sparkline } from "../components/chart";
import { AlertIcon, BoxIcon, CheckIcon } from "../components/icons";
import { ChartCard, percent, RangePicker } from "../components/metrics";
import { Panel } from "../components/panel";
import { MonitoringTabs } from "../components/monitoring-tabs";
import { ProjectFilter } from "../components/project-filter";
import { StatusText } from "../components/status";
import { perMinute } from "../components/traffic";
import { Alert, buttonLink, cn } from "../components/ui";
import { CHANNEL_NAME, RULES } from "../lib/alert-rules";
import { formatBytes, formatDuration, plural, timeAgo } from "../lib/format";
import { alertSettingsQuery, monitoringQuery, projectsQuery, trafficQuery } from "../queries";
import { Page } from "./AppShell";

type ServiceStatus = Parameters<typeof StatusText>[0]["status"];

/** The server and everything on it, or only the services of one project. */
export function MonitoringPage() {
  const { project } = useSearch({ from: "/app/monitoring" });
  const navigate = useNavigate({ from: "/monitoring" });
  const [range, setRange] = useState<MonitorRange>("1h");
  const { data, error, isPending } = useQuery(monitoringQuery(range));
  const { data: projects = [] } = useQuery(projectsQuery);
  const name = projects.find((p) => p.id === project)?.name;
  const services = data?.services.filter((s) => !project || s.projectId === project) ?? [];
  const incidents = data?.incidents.filter((i) => !project || i.projectId === project) ?? [];
  const open = incidents.filter((incident) => !incident.resolvedAt);
  const last = data?.server.points.at(-1);

  return (
    <Page
      crumbs={[{ label: "Monitoring" }]}
      title="Monitoring"
      description={
        project
          ? `CPU, memory and uptime of what runs in ${name ?? "this project"}. Read once a minute, kept for 7 days.`
          : "CPU, memory and uptime of the server and everything on it. Read once a minute, kept for 7 days."
      }
      actions={
        <>
          {project ? null : (
            <ProjectFilter onPick={(id) => void navigate({ search: { project: id } })} />
          )}
          <RangePicker value={range} onChange={setRange} />
        </>
      }
    >
      <MonitoringTabs project={project} />
      {error ? (
        <Alert>{error.message}</Alert>
      ) : isPending || !data ? (
        <div className="h-64 animate-pulse rounded-2xl bg-muted/50" aria-busy="true" />
      ) : (
        <div className="space-y-5">
          <div
            className={cn(
              "flex items-center gap-3 rounded-2xl border px-5 py-4 text-sm",
              open.length > 0 && "border-destructive",
            )}
          >
            {open.length ? (
              <AlertIcon className="size-4 shrink-0 text-destructive" />
            ) : (
              <CheckIcon className="size-4 shrink-0 text-live" />
            )}
            {open.length
              ? `${open.length} ${open.length === 1 ? "incident is" : "incidents are"} open: ${open
                  .map((incident) => incident.title)
                  .join(", ")}.`
              : "No open incidents. Everything that should answer is answering."}
          </div>

          {project ? (
            <ProjectTotals services={services} />
          ) : (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <ChartCard
                title={`Server CPU, ${data.server.cpus} cores`}
                value={last ? percent(last.cpu) : undefined}
              >
                <LineChart
                  label="Server CPU load"
                  range={range}
                  max={100}
                  points={data.server.points.map((p) => ({ t: p.t, v: p.cpu }))}
                  format={percent}
                />
              </ChartCard>
              <ChartCard
                title="Server memory"
                value={
                  last
                    ? `${formatBytes(last.memory)} of ${formatBytes(data.server.memoryTotal)}`
                    : undefined
                }
              >
                <LineChart
                  label="Server memory"
                  range={range}
                  max={data.server.memoryTotal}
                  points={data.server.points.map((p) => ({ t: p.t, v: p.memory }))}
                  format={formatBytes}
                />
              </ChartCard>
            </div>
          )}

          <ServicesTable services={services} inProject={Boolean(project)} />

          <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-3">
            <div className="min-w-0 lg:col-span-2">
              <Incidents incidents={incidents} />
            </div>
            <div className="min-w-0 space-y-5">
              <AlertsPanel project={project} />
              <TrafficPanel project={project} />
            </div>
          </div>
        </div>
      )}
    </Page>
  );
}

/** What the project's services use together, now. */
function ProjectTotals({ services }: { services: MonitoredService[] }) {
  const sum = (key: "cpu" | "memory") => services.reduce((all, s) => all + (s[key] ?? 0), 0);
  const running = services.filter((s) => s.cpu != null).length;
  return (
    <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-2xl border bg-border sm:grid-cols-3">
      {[
        ["Running", `${running} of ${services.length}`, "apps and databases"],
        ["CPU now", percent(sum("cpu")), "of one core, all services together"],
        ["Memory now", formatBytes(sum("memory")), "all services together"],
      ].map(([label, value, detail]) => (
        <div key={label} className="bg-card px-5 py-4">
          <dt className="text-[13px] text-muted-foreground">{label}</dt>
          <dd className="mt-0.5 text-2xl font-semibold tabular-nums">{value}</dd>
          <dd className="mt-0.5 text-[13px] text-muted-foreground">{detail}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---------------------------------------------------------------- services

function ServiceMark({ service }: { service: MonitoredService }) {
  const brand = service.engine ?? service.stack;
  return brand ? (
    <BrandIcon name={brand} className="size-[22px]" />
  ) : (
    <BoxIcon className="size-[22px] text-muted-foreground" />
  );
}

function ServicesTable({
  services,
  inProject,
}: {
  services: MonitoredService[];
  inProject: boolean;
}) {
  return (
    <section className="overflow-hidden rounded-2xl border bg-card">
      <div className="px-5 pt-5 pb-3">
        <h2 className="text-sm font-semibold">Services</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Every app and database. Open one to see its charts.
        </p>
      </div>
      {services.length === 0 ? (
        <p className="px-5 pb-8 text-sm text-muted-foreground">
          Nothing to watch yet. Deploy an app or create a database.
        </p>
      ) : (
        <ul className="mx-5 divide-y border-t">
          {services.map((service) => (
            <li key={service.id}>
              <Link
                {...(service.kind === "app"
                  ? {
                      to: "/apps/$appId",
                      params: { appId: service.id },
                      search: { tab: "metrics" as const },
                    }
                  : { to: "/databases/$databaseId", params: { databaseId: service.id } })}
                className="group flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
              >
                <ServiceMark service={service} />
                <span className="min-w-0 flex-1 basis-40">
                  <span className="block truncate text-sm font-medium group-hover:underline">
                    {service.name}
                  </span>
                  {inProject ? null : (
                    <span className="block truncate text-[13px] text-muted-foreground">
                      {service.projectName}
                    </span>
                  )}
                </span>
                <span className="hidden w-28 text-xs sm:block">
                  {service.uptime != null ? (
                    <>
                      <span
                        className={cn(
                          "font-medium tabular-nums",
                          service.uptime < 99 && "text-destructive",
                        )}
                      >
                        {service.uptime}% up
                      </span>
                      <span className="block text-muted-foreground tabular-nums">
                        {service.responseMs != null ? `${service.responseMs} ms` : "no answer"}
                      </span>
                    </>
                  ) : (
                    <span className="text-muted-foreground">
                      {service.kind === "database" ? "Internal only" : "No checks yet"}
                    </span>
                  )}
                </span>
                <Sparkline values={service.spark} className="hidden text-live md:block" />
                <span className="w-24 text-right text-xs tabular-nums">
                  {service.cpu != null && service.memory != null ? (
                    <>
                      <span className="font-medium">{percent(service.cpu)}</span>
                      <span className="block text-muted-foreground">
                        {formatBytes(service.memory)}
                      </span>
                    </>
                  ) : (
                    <span className="text-muted-foreground">Not running</span>
                  )}
                </span>
                <StatusText status={service.status as ServiceStatus} className="sm:w-24" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- incidents

const KIND_LABEL: Record<Incident["kind"], string> = {
  app_down: "App down",
  deploy_failed: "Deploy failed",
  server_memory: "Memory",
  server_disk: "Disk",
  address_down: "Address down",
  app_memory: "Memory",
  app_cpu: "CPU",
  app_errors: "Errors",
  app_slow: "Slow",
  log_line: "Log",
};

function Incidents({ incidents }: { incidents: Incident[] }) {
  return (
    <Panel title="Incidents" description="What went wrong in the last 30 days, newest first.">
      {incidents.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          Nothing so far. An app that stops answering, a failed deploy or a full disk shows up here.
        </p>
      ) : (
        <ul className="space-y-2">
          {incidents.map((incident) => {
            const ongoing = !incident.resolvedAt;
            return (
              <li
                key={incident.id}
                className={cn(
                  "flex items-start gap-3 rounded-xl border px-3 py-2.5",
                  ongoing && "border-destructive/30 bg-destructive/5",
                )}
              >
                <span
                  className={cn(
                    "mt-1.5 size-2 shrink-0 rounded-full",
                    ongoing ? "bg-destructive" : "bg-muted-foreground/40",
                  )}
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    <Link
                      to="/monitoring/incidents/$incidentId"
                      params={{ incidentId: incident.id }}
                      className="hover:underline"
                    >
                      {incident.title}
                    </Link>
                  </p>
                  {incident.detail ? (
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {incident.detail}
                    </p>
                  ) : null}
                </div>
                <div className="shrink-0 text-right text-xs text-muted-foreground">
                  <span className="rounded-full border px-2 py-0.5">
                    {KIND_LABEL[incident.kind]}
                  </span>
                  <span className="mt-1 block">
                    {timeAgo(incident.startedAt)}
                    {incident.kind === "deploy_failed" || incident.kind === "log_line"
                      ? ""
                      : ongoing
                        ? " · ongoing"
                        : ` · ${formatDuration(
                            new Date(incident.resolvedAt ?? 0).getTime() -
                              new Date(incident.startedAt).getTime(),
                          )}`}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- alerts

function AlertsPanel({ project }: { project?: string }) {
  const { data } = useQuery(alertSettingsQuery);
  const on =
    data?.rules.filter(
      (rule) =>
        rule.enabled &&
        // In a project: its own rules, and the ones for every app.
        (!project || (!RULES[rule.kind].server && (rule.projectId ?? project) === project)),
    ).length ?? 0;
  const places = [...new Set(data?.channels.map((channel) => CHANNEL_NAME[channel.type]))];
  return (
    <Panel
      title="Alerts"
      description={
        !data
          ? undefined
          : places.length === 0
            ? "Nobody gets a message yet when something goes wrong."
            : `${plural(on, "rule")} ${on === 1 ? "is" : "are"} on. They go to ${places.join(", ")}.`
      }
    >
      <Link to="/monitoring/alerts" search={{ project }} className={buttonLink}>
        {places.length === 0 ? "Set up alerts" : "Change alerts"}
      </Link>
    </Panel>
  );
}

function TrafficPanel({ project }: { project?: string }) {
  const { data } = useQuery(trafficQuery({ range: "1h", project }));
  return (
    <Panel
      title="Traffic"
      description={
        !data
          ? undefined
          : data.requests === 0
            ? "No requests in the last hour."
            : `${perMinute(data.requests)} requests a minute in the last hour, ${
                data.errors ? percent(data.errors) : "none"
              } with an error.`
      }
    >
      <Link to="/monitoring/traffic" search={{ project }} className={buttonLink}>
        See traffic
      </Link>
    </Panel>
  );
}
