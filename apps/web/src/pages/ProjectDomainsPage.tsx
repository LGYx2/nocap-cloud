import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { AddDomain, AppDomains, MovingGuide } from "../components/domains";
import { GlobeIcon } from "../components/icons";
import { Alert } from "../components/ui";
import { projectApplicationsQuery, projectQuery } from "../queries";
import { Page } from "./AppShell";

/** Every domain of the project, under the app it opens. */
export function ProjectDomainsPage() {
  const { projectId } = useParams({ from: "/app/projects/$projectId/domains" });
  const { data: project } = useQuery(projectQuery(projectId));
  const { data: apps, error } = useQuery(projectApplicationsQuery(projectId));

  return (
    <Page
      crumbs={[{ label: "Domains" }]}
      title="Domains"
      description={`Every address in ${project?.name ?? "this project"} and the app it opens.`}
    >
      {error ? (
        <Alert>{error.message}</Alert>
      ) : !apps ? (
        <div className="h-64 animate-pulse rounded-2xl bg-muted/50" aria-busy="true" />
      ) : apps.length === 0 ? (
        <div className="flex flex-col items-center rounded-2xl border border-dashed px-6 py-14 text-center">
          <GlobeIcon className="size-6 text-muted-foreground" />
          <h2 className="mt-3 text-sm font-semibold">No apps yet</h2>
          <p className="mt-1.5 max-w-sm text-sm text-muted-foreground">
            A domain opens an app. Add one in Services first.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <div className="min-w-0 space-y-5 lg:col-span-2">
            <AddDomain key={projectId} apps={apps} />
            {apps.map((app) => (
              <AppDomains key={app.id} app={app} link />
            ))}
          </div>
          <MovingGuide />
        </div>
      )}
    </Page>
  );
}
