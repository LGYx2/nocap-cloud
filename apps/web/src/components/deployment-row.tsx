import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Deployment } from "@nocap/shared";
import { clockTime, dayLabel, deploymentDuration, timeAgo } from "../lib/format";
import { allApplicationsQuery } from "../queries";
import { BrandIcon } from "./brand";
import { AlertIcon, CheckIcon, ClockIcon, GitBranchIcon, SpinnerIcon, TerminalIcon } from "./icons";
import { StatusText } from "./status";

/** What happened to it, for the list of one app, where the app's own icon says nothing new. */
function Outcome({ status }: { status: Deployment["status"] }) {
  if (status === "failed") return <AlertIcon className="size-[18px] text-destructive" />;
  if (status === "running") return <CheckIcon className="size-[18px] text-live" />;
  if (status === "building" || status === "queued")
    return <SpinnerIcon className="size-[18px] text-busy" />;
  return <ClockIcon className="size-[18px] text-muted-foreground" />;
}

/** One deployment in a list: what changed, where, when, how long and how it went. Opens its log. */
export function DeploymentRow({
  deployment,
  showApp = true,
  showProject = false,
  time = "ago",
}: {
  deployment: Deployment;
  showApp?: boolean;
  showProject?: boolean;
  /** "clock" under a title that already says the day. */
  time?: "ago" | "clock";
}) {
  const { data: apps } = useQuery({ ...allApplicationsQuery, enabled: showApp });
  const app = apps?.find((a) => a.id === deployment.applicationId);
  const duration = deploymentDuration(deployment.startedAt, deployment.finishedAt);
  const where = showApp
    ? `${deployment.applicationName}${showProject && app ? ` in ${app.projectName}` : ""}`
    : "";
  return (
    <Link
      to="/apps/$appId"
      params={{ appId: deployment.applicationId }}
      search={{ deployment: deployment.id }}
      className="group flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 py-3 sm:flex-nowrap"
    >
      {showApp ? (
        app?.stack ? (
          <BrandIcon name={app.stack} className="size-[22px]" />
        ) : (
          <GitBranchIcon className="size-[22px] shrink-0 text-muted-foreground" />
        )
      ) : (
        <Outcome status={deployment.status} />
      )}
      <span className="min-w-0 flex-1 max-sm:basis-[calc(100%-38px)]">
        <span className="block truncate text-sm font-medium group-hover:underline">
          {deployment.commitMessage ??
            (deployment.imageTag ? `Image ${deployment.imageTag}` : "Manual deployment")}
        </span>
        <span className="block truncate text-[13px] text-muted-foreground">
          {where}
          {where && deployment.commitSha ? ", " : ""}
          {deployment.commitSha ? (
            <span className="font-mono text-xs">{deployment.commitSha.slice(0, 7)}</span>
          ) : null}
          {deployment.trigger === "go_back"
            ? `${where || deployment.commitSha ? ", " : ""}went back to it`
            : ""}
        </span>
        {deployment.error ? (
          <span className="block text-[13px] break-words text-destructive">{deployment.error}</span>
        ) : null}
      </span>
      <span className="shrink-0 text-[13px] text-muted-foreground tabular-nums max-sm:order-last sm:w-40">
        {time === "clock" && dayLabel(deployment.createdAt) !== "Today"
          ? clockTime(deployment.createdAt)
          : timeAgo(deployment.createdAt)}
        {duration ? `, ${duration}` : ""}
      </span>
      <StatusText
        status={deployment.status}
        label={deployment.status === "running" ? "Live" : undefined}
        className="shrink-0 max-sm:ml-[38px] sm:w-24"
      />
      <span className="hidden shrink-0 items-center gap-2 text-[13px] sm:inline-flex">
        <TerminalIcon className="size-3.5 text-muted-foreground" />
        Log
      </span>
    </Link>
  );
}

/** Deployments under a title per day, each day in its own card. */
export function DeploymentDays({
  deployments,
  showProject,
}: {
  deployments: Deployment[];
  showProject: boolean;
}) {
  const days = new Map<string, Deployment[]>();
  for (const deployment of deployments) {
    const day = dayLabel(deployment.createdAt);
    days.set(day, [...(days.get(day) ?? []), deployment]);
  }
  return (
    <div className="space-y-6">
      {[...days].map(([day, list]) => (
        <section key={day}>
          <h2 className="mb-2.5 text-sm font-semibold">{day}</h2>
          <ul className="divide-y rounded-2xl border bg-card px-5 py-1">
            {list.map((deployment) => (
              <li key={deployment.id}>
                <DeploymentRow deployment={deployment} showProject={showProject} time="clock" />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
