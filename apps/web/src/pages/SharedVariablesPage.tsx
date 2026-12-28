import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import type { Project, SharedVar } from "@nocap/shared";
import { PlusIcon, TrashIcon } from "../components/icons";
import { Panel } from "../components/panel";
import { Alert, Button } from "../components/ui";
import {
  NameInput,
  SaveVariables,
  ShowValues,
  useVariables,
  ValueInput,
} from "../components/variables";
import { projectQuery, queryClient, sharedVarsQuery } from "../queries";
import { Page } from "./AppShell";

export function SharedVariablesPage() {
  const { projectId } = useParams({ from: "/app/projects/$projectId/variables" });
  const { data: project, error } = useQuery(projectQuery(projectId));
  return (
    <Page
      crumbs={[{ label: "Shared variables" }]}
      title="Shared variables"
      description={`Set a value once and use it in every app of ${project?.name ?? "the project"}.`}
    >
      {error ? (
        <Alert>{error.message}</Alert>
      ) : !project ? (
        <div className="h-64 animate-pulse rounded-2xl bg-muted/50" aria-busy="true" />
      ) : (
        // The switcher can open another project on this same page, so each gets its own form.
        <div key={project.id} className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
          <div className="min-w-0 lg:col-span-2">
            <Variables project={project} />
          </div>
          <Panel title="How it works">
            <div className="space-y-2.5 text-sm text-muted-foreground">
              <p>An app that sets the same name keeps its own value.</p>
              <p>Changes apply on the next deploy of each app.</p>
              <p>Values are encrypted on the server. Showing them is noted in Activity.</p>
            </div>
          </Panel>
        </div>
      )}
    </Page>
  );
}

const names = (list: string[]) =>
  list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;

function Variables({ project }: { project: Project }) {
  const { data, isPending, error } = useQuery(sharedVarsQuery(project.id));
  const form = useVariables<{ vars: SharedVar[] }>(
    `/api/projects/${project.id}/variables`,
    data?.vars,
    (result) => {
      queryClient.setQueryData(sharedVarsQuery(project.id).queryKey, result);
      // The Environment tab of each app lists them too.
      void queryClient.invalidateQueries({ queryKey: ["application"] });
    },
  );
  const usedBy = (apps: string[]) => {
    if (apps.length) return `Used by ${names(apps)}`;
    return project.applicationCount ? "Every app sets its own value" : "No apps yet";
  };

  if (error) return <Alert>{error.message}</Alert>;
  return (
    <Panel
      title="Variables"
      actions={
        <>
          <ShowValues form={form} />
          <Button variant="outline" onClick={form.add}>
            <PlusIcon />
            Add variable
          </Button>
        </>
      }
      footer={<SaveVariables form={form} saved="Saved. Redeploy the apps to apply." />}
    >
      {isPending ? (
        <div className="h-24 animate-pulse rounded-lg bg-muted/50" />
      ) : form.rows.length === 0 ? (
        <p className="border-t pt-4 text-sm text-muted-foreground">
          No shared variables yet. Add one that more than one app needs.
        </p>
      ) : (
        <ul className="divide-y border-t">
          {form.rows.map((row, index) => {
            // Saved ones come first, in the saved order. A new row keeps its name field while
            // someone types a name that is already there.
            const saved = data?.vars.find((v) => v.key === row.key);
            const first = form.rows.findIndex((r) => r.key === row.key) === index;
            return (
              <li
                key={row.id}
                className="flex flex-col gap-2 py-4 last:pb-0 sm:flex-row sm:items-center sm:gap-4"
              >
                <div className="min-w-0 flex-1">
                  {saved && first ? (
                    <>
                      <p className="font-mono text-xs break-all">{row.key}</p>
                      <p className="mt-0.5 text-[13px] text-muted-foreground">
                        {usedBy(saved.usedBy)}
                      </p>
                    </>
                  ) : (
                    <NameInput row={row} form={form} className="w-full" />
                  )}
                </div>
                <div className="flex min-w-0 flex-1 gap-2">
                  <ValueInput row={row} form={form} />
                  <Button
                    variant="ghost"
                    aria-label={`Remove ${row.key || "variable"}`}
                    onClick={() => form.remove(row.id)}
                    className="px-2.5 text-muted-foreground hover:text-destructive"
                  >
                    <TrashIcon />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
