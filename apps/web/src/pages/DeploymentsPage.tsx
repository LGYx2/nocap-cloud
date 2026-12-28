import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { DeploymentStatus } from "@nocap/shared";
import { useState } from "react";
import { DeploymentDays } from "../components/deployment-row";
import { RocketIcon } from "../components/icons";
import { ProjectFilter } from "../components/project-filter";
import { Alert, FilterButton } from "../components/ui";
import { deploymentsQuery, projectsQuery } from "../queries";
import { Page } from "./AppShell";

const FILTERS: Array<{ label: string; match: (s: DeploymentStatus) => boolean }> = [
  { label: "All", match: () => true },
  { label: "In progress", match: (s) => s === "queued" || s === "building" },
  { label: "Live", match: (s) => s === "running" },
  { label: "Failed", match: (s) => s === "failed" },
];

/** Every deployment on the server or in one project, newest first. */
export function DeploymentsPage() {
  const { project } = useSearch({ from: "/app/deployments" });
  const navigate = useNavigate({ from: "/deployments" });
  const { data: all = [], isPending, error } = useQuery(deploymentsQuery);
  const { data: projects = [] } = useQuery(projectsQuery);
  const [filter, setFilter] = useState(0);
  const data = project ? all.filter((d) => d.projectId === project) : all;
  const visible = data.filter((d) => FILTERS[filter]?.match(d.status) ?? true);
  const name = projects.find((p) => p.id === project)?.name;

  return (
    <Page
      crumbs={[{ label: "Deployments" }]}
      title="Deployments"
      description={`Every build and release ${name ? `in ${name}` : "on this server"}. Click one to read its log.`}
      actions={
        <>
          {project ? null : (
            <ProjectFilter onPick={(id) => void navigate({ search: { project: id } })} />
          )}
          <div role="group" aria-label="Filter" className="flex flex-wrap gap-2">
            {FILTERS.map((f, index) => {
              const count = data.filter((d) => f.match(d.status)).length;
              // Nothing in progress most of the time, so that one shows only when there is.
              if (f.label === "In progress" && count === 0 && filter !== index) return null;
              return (
                <FilterButton
                  key={f.label}
                  active={filter === index}
                  aria-pressed={filter === index}
                  onClick={() => setFilter(index)}
                >
                  {f.label} {count}
                </FilterButton>
              );
            })}
          </div>
        </>
      }
    >
      {error ? (
        <Alert>{error.message}</Alert>
      ) : isPending ? (
        <div className="h-64 animate-pulse rounded-2xl border bg-muted/50" aria-busy="true" />
      ) : visible.length === 0 ? (
        <div className="flex flex-col items-center rounded-2xl border border-dashed px-6 py-14 text-center">
          <RocketIcon className="size-6 text-muted-foreground" />
          <p className="mt-3 text-sm font-medium">Nothing here yet</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Deploy an app from its page in{" "}
            {project ? (
              <Link to="/projects/$projectId" params={{ projectId: project }} className="underline">
                Services
              </Link>
            ) : (
              <Link to="/projects" className="underline">
                Projects
              </Link>
            )}
            .
          </p>
        </div>
      ) : (
        <DeploymentDays deployments={visible} showProject={!project} />
      )}
    </Page>
  );
}
