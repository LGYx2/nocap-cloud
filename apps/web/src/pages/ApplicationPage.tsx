import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import type { AppAction, Application, Deployment } from "@nocap/shared";
import { canGoBack } from "@nocap/shared/constants";
import { useState } from "react";
import { api, DEMO } from "../api";
import { Dialog } from "../components/dialog";
import {
  ExternalLinkIcon,
  GitBranchIcon,
  ImageIcon,
  PlayIcon,
  RefreshIcon,
  RocketIcon,
  SpinnerIcon,
  StopIcon,
} from "../components/icons";
import { BrandIcon } from "../components/brand";
import { DomainLink } from "../components/domains";
import { MetricsPanel } from "../components/metrics";
import { AppTraffic } from "../components/traffic";
import { StatusText } from "../components/status";
import { DeploymentLogView, Terminal } from "../components/terminal";
import { Alert, Button, buttonLink, cn } from "../components/ui";
import { timeAgo } from "../lib/format";
import {
  appLogsQuery,
  applicationDeploymentsQuery,
  applicationQuery,
  refreshApps,
} from "../queries";
import { Page } from "./AppShell";
import { DomainsTab, SettingsTab } from "./ApplicationTabs";
import { EnvironmentTab } from "./EnvironmentTab";
import { DeploymentRow } from "../components/deployment-row";

import { APP_TABS, type AppTab } from "./app-tabs";

const TAB_LABEL: Record<AppTab, string> = {
  deployments: "Deployments",
  logs: "Logs",
  metrics: "Metrics",
  domains: "Domains",
  environment: "Environment",
  settings: "Settings",
};

const busy = (status: string) => status === "building" || status === "queued";

export function ApplicationPage() {
  const { appId } = useParams({ from: "/app/apps/$appId" });
  const search = useSearch({ from: "/app/apps/$appId" });
  const navigate = useNavigate({ from: "/apps/$appId" });
  const tab: AppTab = search.tab ?? "deployments";
  const { data: app, error, isPending } = useQuery(applicationQuery(appId));

  const setTab = (next: AppTab) =>
    void navigate({
      search: (prev) => ({ ...prev, tab: next === "deployments" ? undefined : next }),
    });
  const openDeployment = (id: string | undefined) =>
    void navigate({ search: (prev) => ({ ...prev, deployment: id }) });

  const deploy = useMutation({
    mutationFn: () =>
      api<{ deployment: Deployment }>(`/api/applications/${appId}/deploy`, { method: "POST" }),
    onSuccess: async () => {
      // The live log shows at the top of the Deployments tab.
      await refreshApps(appId);
      void navigate({ search: { tab: undefined, deployment: undefined } });
    },
  });

  const action = useMutation({
    mutationFn: (name: AppAction) =>
      api<{ application: Application }>(`/api/applications/${appId}/actions/${name}`, {
        method: "POST",
      }),
    onSuccess: () => refreshApps(appId),
  });

  const crumbs = [{ label: app?.name ?? "App" }];

  if (error) {
    return (
      <Page crumbs={crumbs} title="App">
        <Alert>{error.message}</Alert>
      </Page>
    );
  }

  const deploying = app ? busy(app.status) : false;
  const url = app?.domains[0] ? `https://${app.domains[0]}` : null;

  return (
    <Page
      crumbs={crumbs}
      heading={
        app ? (
          <div className="flex min-w-0 flex-[1_1_20rem] items-center gap-3">
            {app.stack ? (
              <BrandIcon name={app.stack} className="size-8" />
            ) : app.source === "image" ? (
              <ImageIcon className="size-8 shrink-0 text-muted-foreground" />
            ) : (
              <GitBranchIcon className="size-8 shrink-0 text-muted-foreground" />
            )}
            <div className="min-w-0">
              <h1 className="truncate text-2xl font-semibold tracking-tight">{app.name}</h1>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[13px] text-muted-foreground">
                <StatusText status={app.status} className="text-foreground" />
                {app.domains.slice(0, 2).map((domain) => (
                  <DomainLink key={domain} hostname={domain} className="text-foreground" />
                ))}
                {app.domains.length > 2 ? <span>+{app.domains.length - 2}</span> : null}
                <span>
                  {app.lastDeployment
                    ? `Deployed ${timeAgo(app.lastDeployment.createdAt)}`
                    : "Never deployed"}
                </span>
              </p>
            </div>
          </div>
        ) : (
          <div className="h-14" />
        )
      }
      actions={
        app ? (
          <>
            {url && !DEMO ? (
              <a href={url} target="_blank" rel="noreferrer" className={buttonLink}>
                <ExternalLinkIcon />
                Open
              </a>
            ) : null}
            {app.status === "stopped" ? (
              <Button
                variant="outline"
                onClick={() => action.mutate("start")}
                disabled={action.isPending}
              >
                <PlayIcon />
                Start
              </Button>
            ) : app.lastDeployment ? (
              <>
                <Button
                  variant="outline"
                  onClick={() => action.mutate("restart")}
                  disabled={action.isPending || deploying}
                  title="Restart the running container"
                >
                  <RefreshIcon />
                  Restart
                </Button>
                <Button
                  variant="outline"
                  onClick={() => action.mutate("stop")}
                  disabled={action.isPending || deploying || app.status !== "running"}
                  title="Stop the app"
                >
                  <StopIcon />
                  Stop
                </Button>
              </>
            ) : null}
            <Button onClick={() => deploy.mutate()} disabled={deploy.isPending || deploying}>
              {deploying ? <SpinnerIcon /> : <RocketIcon />}
              {deploying ? "Deploying" : app.lastDeployment ? "Redeploy" : "Deploy"}
            </Button>
          </>
        ) : null
      }
    >
      {isPending || !app ? (
        <div className="h-32 animate-pulse rounded-2xl bg-muted/50" aria-busy="true" />
      ) : (
        <>
          {deploy.error || action.error ? (
            <div className="mb-4">
              <Alert>{(deploy.error ?? action.error)?.message}</Alert>
            </div>
          ) : null}

          <div
            role="tablist"
            aria-label="Application sections"
            className="flex gap-[22px] overflow-x-auto overflow-y-hidden border-b"
          >
            {APP_TABS.map((name) => (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={tab === name}
                onClick={() => setTab(name)}
                className={cn(
                  "h-11 shrink-0 border-b-2 text-sm transition-colors focus-visible:outline-offset-[-2px]",
                  tab === name
                    ? "border-foreground font-semibold"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {TAB_LABEL[name]}
              </button>
            ))}
          </div>

          <div className="mt-6" role="tabpanel">
            {tab === "deployments" ? (
              <DeploymentsTab app={app} onDeploy={() => deploy.mutate()} />
            ) : tab === "logs" ? (
              <LogsTab app={app} />
            ) : tab === "metrics" ? (
              <MetricsPanel
                targetId={app.id}
                uptime
                traffic={(range) => <AppTraffic app={app.id} range={range} />}
              />
            ) : tab === "domains" ? (
              <DomainsTab app={app} />
            ) : tab === "environment" ? (
              <EnvironmentTab app={app} onDeploy={() => deploy.mutate()} />
            ) : (
              <SettingsTab app={app} />
            )}
          </div>
        </>
      )}

      {app ? (
        <Dialog
          open={Boolean(search.deployment)}
          onClose={() => openDeployment(undefined)}
          title="Deployment log"
          description={`${app.name} · ${search.deployment?.slice(0, 8) ?? ""}`}
          size="xl"
        >
          {search.deployment ? (
            <DeploymentLogView deploymentId={search.deployment} applicationId={app.id} />
          ) : null}
        </Dialog>
      ) : null}
    </Page>
  );
}

/** Where the code comes from, and what starts a deployment. */
function DeploysFrom({ app }: { app: Application }) {
  if (app.source === "image") {
    return (
      <p className="text-sm break-words text-muted-foreground">
        Runs the image <span className="font-mono text-xs text-foreground">{app.image}</span>.
        Deploy again to pull its latest version.
      </p>
    );
  }
  const repo = app.repoUrl?.replace(/^https:\/\//, "").replace(/\.git$/, "");
  const branch = <span className="font-mono text-xs text-foreground">{app.branch}</span>;
  return (
    <p className="text-sm break-words text-muted-foreground">
      {app.autoDeploy && app.gitProvider ? (
        <>
          A push to {branch} in <span className="text-foreground">{repo}</span> deploys {app.name}.
        </>
      ) : (
        <>
          Deploys {branch} from <span className="text-foreground">{repo}</span>.
        </>
      )}{" "}
      The live version keeps running until the new one answers.
    </p>
  );
}

function DeploymentsTab({ app, onDeploy }: { app: Application; onDeploy: () => void }) {
  const live = busy(app.status);
  const { data: deployments = [], isPending } = useQuery(applicationDeploymentsQuery(app.id, live));
  const active = deployments.find((d) => busy(d.status));
  const current = deployments.find((d) => d.status === "running");
  const [backTo, setBackTo] = useState<Deployment>();

  if (isPending) return <div className="h-40 animate-pulse rounded-xl bg-muted/50" />;

  if (deployments.length === 0) {
    return (
      <div className="flex flex-col items-center rounded-2xl border border-dashed px-6 py-14 text-center">
        <span className="flex size-11 items-center justify-center rounded-lg border bg-muted">
          <RocketIcon className="size-5" />
        </span>
        <h3 className="mt-4 text-sm font-semibold">Ready for the first deployment</h3>
        <p className="mt-1.5 max-w-sm text-sm text-muted-foreground">
          {app.source === "git"
            ? "Nocap clones the repository, builds the Dockerfile and starts the app. You can watch every step live."
            : "Nocap pulls the image and starts it. You can watch every step live."}
        </p>
        <Button className="mt-5" onClick={onDeploy}>
          <RocketIcon />
          Deploy now
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <DeploysFrom app={app} />
      {active ? (
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <SpinnerIcon className="size-3.5" />
              Deploying now
            </h3>
            <span className="text-xs text-muted-foreground">
              Started {active.startedAt ? timeAgo(active.startedAt) : "in a moment"}
            </span>
          </div>
          <DeploymentLogView deploymentId={active.id} applicationId={app.id} />
        </section>
      ) : null}

      <ul className="divide-y rounded-2xl border bg-card px-5 py-1">
        {deployments.map((d) => (
          <li key={d.id} className="items-center gap-x-4 sm:flex">
            <DeploymentRow deployment={d} showApp={false} />
            {canGoBack(d, current) ? (
              <button
                type="button"
                disabled={Boolean(active)}
                aria-label={`Go back to ${versionName(d)}`}
                onClick={() => setBackTo(d)}
                className="min-h-8 w-16 shrink-0 text-left max-sm:mb-2 max-sm:ml-[34px] text-[13px] font-medium underline underline-offset-[3px] disabled:opacity-50"
              >
                Go back
              </button>
            ) : (
              <span className="hidden w-16 shrink-0 sm:block" />
            )}
          </li>
        ))}
      </ul>
      <Dialog
        open={Boolean(backTo)}
        onClose={() => setBackTo(undefined)}
        title="Go back to this version?"
        description={`${app.name} switches to a version that already worked. It takes a few seconds, without a new build.`}
      >
        {backTo ? (
          <GoBack app={app} to={backTo} live={current} onDone={() => setBackTo(undefined)} />
        ) : null}
      </Dialog>
      <p className="text-[13px] text-muted-foreground">
        Click a deployment to see its full build log.{" "}
        <Link to="/deployments" search={{ project: app.projectId }} className="underline">
          All deployments in {app.projectName}
        </Link>
      </p>
    </div>
  );
}

function LogsTab({ app }: { app: Application }) {
  const [follow, setFollow] = useState(true);
  const { data, isFetching, refetch } = useQuery(appLogsQuery(app.id, follow));

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">App output</h3>
          <p className="text-xs text-muted-foreground">
            The last 300 lines your app printed.{" "}
            {data && !data.running ? "The app is not running." : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={follow}
              onChange={(e) => setFollow(e.target.checked)}
              className="size-4 accent-foreground"
            />
            Follow
          </label>
          <Button variant="outline" onClick={() => void refetch()} disabled={isFetching}>
            <RefreshIcon className={cn("size-4", isFetching && "animate-spin")} />
            Refresh
          </Button>
        </div>
      </div>
      <Terminal
        text={data?.logs ?? ""}
        title={app.name}
        live={follow && Boolean(data?.running)}
        empty={
          app.lastDeployment
            ? "The app has not printed anything yet."
            : "Deploy the app to see its output here."
        }
        className="max-h-[36rem] min-h-72"
      />
    </section>
  );
}

const versionName = (d: Deployment) =>
  d.commitMessage ?? (d.imageTag ? `Image ${d.imageTag}` : "this version");

function GoBack({
  app,
  to,
  live,
  onDone,
}: {
  app: Application;
  to: Deployment;
  live?: Deployment;
  onDone: () => void;
}) {
  const go = useMutation({
    mutationFn: () =>
      api<{ deployment: Deployment }>(`/api/deployments/${to.id}/go-back`, { method: "POST" }),
    onSuccess: async () => {
      await refreshApps(app.id);
      onDone();
    },
  });
  const version = (d: Deployment) => (
    <>
      {versionName(d)}
      {d.commitSha ? (
        <>
          , <code className="text-xs">{d.commitSha.slice(0, 7)}</code>
        </>
      ) : null}
    </>
  );
  const rows = [
    ["Now", live ? version(live) : "Nothing is live"],
    ["Back to", <span className="font-medium">{version(to)}</span>],
    ["Variables", "Stay as they are now"],
    ["Database", "Is not changed"],
  ] as const;
  return (
    <div className="space-y-4 text-sm">
      <dl className="divide-y border-t">
        {rows.map(([label, value]) => (
          <div key={label} className="flex gap-3 py-2.5">
            <dt className="w-[84px] shrink-0 text-muted-foreground">{label}</dt>
            <dd className="min-w-0 flex-1 break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-muted-foreground">
        {app.autoDeploy && app.gitProvider ? (
          <>
            The next push to <code className="text-xs">{app.branch}</code> deploys the newest code
            again.
          </>
        ) : (
          "Redeploy brings the newest version again."
        )}
      </p>
      {go.error ? <Alert>{go.error.message}</Alert> : null}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button onClick={() => go.mutate()} disabled={go.isPending}>
          {go.isPending ? "Going back…" : "Go back to it"}
        </Button>
      </div>
    </div>
  );
}
