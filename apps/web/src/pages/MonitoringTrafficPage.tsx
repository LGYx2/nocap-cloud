import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { MonitorRange, TrafficReport } from "@nocap/shared";
import { useState } from "react";
import { percent, RangePicker } from "../components/metrics";
import { MonitoringTabs } from "../components/monitoring-tabs";
import { Panel } from "../components/panel";
import { ProjectFilter } from "../components/project-filter";
import { TrafficCharts } from "../components/traffic";
import { Alert, cn, FilterButton } from "../components/ui";
import { projectsQuery, trafficQuery } from "../queries";
import { Page } from "./AppShell";

const COUNT = new Intl.NumberFormat("en");

/** Every request that reached the apps: how many, how fast and what failed. */
export function MonitoringTrafficPage() {
  const { project } = useSearch({ from: "/app/monitoring/traffic" });
  const navigate = useNavigate({ from: "/monitoring/traffic" });
  const [range, setRange] = useState<MonitorRange>("1h");
  const [picked, setPicked] = useState<{ project?: string; app: string }>();
  // Another project has other apps.
  const app = picked && picked.project === project ? picked.app : undefined;
  const { data, error, isPending, isPlaceholderData } = useQuery(
    trafficQuery({ range, project, app }),
  );
  const { data: projects = [] } = useQuery(projectsQuery);
  const name = projects.find((p) => p.id === project)?.name;

  return (
    <Page
      crumbs={[{ label: "Monitoring" }]}
      title="Monitoring"
      description={`Every request that reached ${
        project ? `the apps in ${name ?? "this project"}` : "your apps"
      }, how fast it was and what failed.`}
      actions={
        project ? null : (
          <ProjectFilter onPick={(id) => void navigate({ search: { project: id } })} />
        )
      }
    >
      <MonitoringTabs project={project} />
      {error ? (
        <Alert>{error.message}</Alert>
      ) : isPending ? (
        <div className="h-64 animate-pulse rounded-2xl bg-muted/50" aria-busy="true" />
      ) : (
        <>
          {project && data.apps.length > 1 ? (
            <div role="radiogroup" aria-label="App" className="mb-4 flex flex-wrap gap-2">
              {[{ id: undefined, name: "All apps" }, ...data.apps].map((item) => (
                <FilterButton
                  key={item.id ?? "all"}
                  role="radio"
                  active={app === item.id}
                  aria-checked={app === item.id}
                  onClick={() => setPicked(item.id ? { project, app: item.id } : undefined)}
                >
                  {item.name}
                </FilterButton>
              ))}
            </div>
          ) : null}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">Counted once a minute.</p>
            <RangePicker value={range} onChange={setRange} />
          </div>
          <div
            aria-busy={isPlaceholderData}
            className={cn("space-y-5 transition-opacity", isPlaceholderData && "opacity-60")}
          >
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              <TrafficCharts data={data} errors />
            </div>
            <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,1fr)]">
              <Addresses rows={data.addresses} />
              <div className="min-w-0 space-y-5">
                <Ranking
                  title="Most visited pages"
                  description="Views in the last 24 hours."
                  rows={data.pages}
                  empty="No pages were visited yet."
                />
                <Ranking
                  title="Where visitors come from"
                  rows={data.sources}
                  empty="No visitors to count yet."
                />
                <Panel title="Privacy">
                  <div className="space-y-2.5 text-[13px] text-muted-foreground">
                    <p>
                      Counted from the server log, without cookies and without a script in your
                      site.
                    </p>
                    <p>Visitor addresses are not stored.</p>
                  </div>
                </Panel>
              </div>
            </div>
          </div>
        </>
      )}
    </Page>
  );
}

function Addresses({ rows }: { rows: TrafficReport["addresses"] }) {
  return (
    <Panel title="Addresses" description="Slowest first, in the last 24 hours.">
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No requests yet. Only what comes in through a domain is counted.
        </p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-right text-[13px] text-muted-foreground">
              <th scope="col" className="pb-2.5 text-left font-normal">
                Address
              </th>
              <th scope="col" className="pb-2.5 pl-3 font-normal">
                Slowest 5%
              </th>
              <th scope="col" className="pb-2.5 pl-3 font-normal">
                Requests
              </th>
              <th scope="col" className="pb-2.5 pl-3 font-normal">
                Errors
              </th>
            </tr>
          </thead>
          <tbody className="divide-y border-t">
            {rows.map((row) => (
              <tr key={`${row.app} ${row.path}`} className="text-right tabular-nums">
                <td className="py-2.5 text-left">
                  <code className="text-xs [overflow-wrap:anywhere]">{row.path}</code>
                  <span className="mt-0.5 block text-[13px] text-muted-foreground">{row.app}</span>
                </td>
                <td className="pl-3 whitespace-nowrap">
                  {row.slowest != null ? `${COUNT.format(row.slowest)} ms` : "–"}
                </td>
                <td className="pl-3">{COUNT.format(row.requests)}</td>
                <td className={cn("pl-3", row.errors >= 1 && "font-medium text-destructive")}>
                  {row.errors ? percent(row.errors) : "0%"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

function Ranking({
  title,
  description,
  rows,
  empty,
}: {
  title: string;
  description?: string;
  rows: TrafficReport["pages"];
  empty: string;
}) {
  return (
    <Panel title={title} description={description}>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="divide-y border-t text-sm">
          {rows.map((row) => (
            <li key={row.name} className="flex justify-between gap-4 py-2.5 last:pb-0">
              <span className="min-w-0 [overflow-wrap:anywhere]">{row.name || "Direct"}</span>
              <span className="tabular-nums">{COUNT.format(row.views)}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
