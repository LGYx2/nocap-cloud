import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { BrandIcon } from "../components/brand";
import { DatabaseForm, engineLabel, versionLabel } from "../components/database";
import { Dialog } from "../components/dialog";
import { DatabaseIcon, PlusIcon } from "../components/icons";
import { ProjectFilter } from "../components/project-filter";
import { StatusText } from "../components/status";
import { Alert, Button } from "../components/ui";
import { databasesQuery, projectsQuery } from "../queries";
import { Page } from "./AppShell";

/** Every database on the server, or those of one project. */
export function DatabasesPage() {
  const { project } = useSearch({ from: "/app/databases" });
  const navigate = useNavigate({ from: "/databases" });
  const { data: all = [], isPending, error } = useQuery(databasesQuery);
  const { data: projects = [] } = useQuery(projectsQuery);
  const [adding, setAdding] = useState(false);
  const databases = project ? all.filter((db) => db.projectId === project) : all;
  const name = projects.find((p) => p.id === project)?.name;

  return (
    <Page
      crumbs={[{ label: "Databases" }]}
      title="Databases"
      description={`Every database ${name ? `in ${name}` : "on this server"}. Each keeps its data in its own volume, and only apps on this server can reach it.`}
      actions={
        <>
          {project ? null : (
            <ProjectFilter onPick={(id) => void navigate({ search: { project: id } })} />
          )}
          <Button onClick={() => setAdding(true)}>
            <PlusIcon />
            New database
          </Button>
        </>
      }
    >
      {error ? (
        <Alert>{error.message}</Alert>
      ) : isPending ? (
        <div className="h-32 animate-pulse rounded-2xl bg-muted/50" aria-busy="true" />
      ) : databases.length === 0 ? (
        <div className="flex flex-col items-center rounded-2xl border border-dashed px-6 py-14 text-center">
          <DatabaseIcon className="size-6 text-muted-foreground" />
          <h2 className="mt-3 text-sm font-semibold">No databases yet</h2>
          <p className="mt-1.5 max-w-sm text-sm text-muted-foreground">
            Create one and link it to an app. The app gets a ready connection URL, like
            DATABASE_URL, on its next deploy.
          </p>
          <Button className="mt-5" variant="outline" onClick={() => setAdding(true)}>
            <PlusIcon />
            Create a database
          </Button>
        </div>
      ) : (
        <ul className="divide-y rounded-2xl border bg-card px-5 py-1">
          {databases.map((db) => (
            <li key={db.id}>
              <Link
                to="/databases/$databaseId"
                params={{ databaseId: db.id }}
                className="group flex flex-wrap items-center gap-x-3.5 gap-y-1 py-3"
              >
                <BrandIcon name={db.engine} className="size-[22px]" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium group-hover:underline">
                    {db.name}
                  </span>
                  <span className="block truncate text-[13px] text-muted-foreground">
                    {engineLabel(db.engine)} {versionLabel(db.version)}
                    {project ? "" : `, in ${db.projectName}`}
                  </span>
                </span>
                <span className="truncate text-[13px] text-muted-foreground max-sm:order-last max-sm:w-full max-sm:pl-9 sm:w-48">
                  {db.links.length === 0
                    ? "Not linked to an app"
                    : `Used by ${[...new Set(db.links.map((l) => l.applicationName))].join(", ")}`}
                </span>
                <StatusText status={db.status} className="sm:w-20" />
              </Link>
            </li>
          ))}
        </ul>
      )}

      <Dialog
        open={adding}
        onClose={() => setAdding(false)}
        title="New database"
        description="It starts in the background. This takes a minute the first time, while the image downloads."
        size="lg"
      >
        <DatabaseForm
          projectId={project}
          onCancel={() => setAdding(false)}
          onDone={(db) => {
            setAdding(false);
            void navigate({ to: "/databases/$databaseId", params: { databaseId: db.id } });
          }}
        />
      </Dialog>
    </Page>
  );
}
