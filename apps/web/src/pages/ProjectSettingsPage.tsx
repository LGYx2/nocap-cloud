import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import type { Project } from "@nocap/shared";
import { type FormEvent, useState } from "react";
import { api } from "../api";
import { Dialog } from "../components/dialog";
import { ChevronRightIcon, KeyIcon, TrashIcon } from "../components/icons";
import { Panel } from "../components/panel";
import { Alert, Button, Field } from "../components/ui";
import { plural } from "../lib/format";
import { projectQuery, queryClient } from "../queries";
import { Page } from "./AppShell";
import { ProjectForm } from "./ProjectForm";

export function ProjectSettingsPage() {
  const { projectId } = useParams({ from: "/app/projects/$projectId/settings" });
  const { data: project, error } = useQuery(projectQuery(projectId));

  return (
    <Page
      narrow
      crumbs={[{ label: "Project settings" }]}
      title="Project settings"
      description="The name of the project, and how to delete it."
    >
      {error ? (
        <Alert>{error.message}</Alert>
      ) : !project ? (
        <div className="h-64 animate-pulse rounded-2xl bg-muted/50" aria-busy="true" />
      ) : (
        // The switcher can open another project on this same page, so each gets its own form.
        <div key={project.id} className="space-y-5">
          <Panel title="General">
            <ProjectForm project={project} />
          </Panel>
          <Link
            to="/projects/$projectId/variables"
            params={{ projectId: project.id }}
            className="group flex items-center gap-3.5 rounded-2xl border bg-card px-5 py-3.5"
          >
            <KeyIcon className="size-[18px] shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">Shared variables</span>
              <span className="block text-[13px] text-muted-foreground">
                Values that every app in {project.name} can use
              </span>
            </span>
            <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
          </Link>
          <DeleteProject project={project} />
        </div>
      )}
    </Page>
  );
}

function DeleteProject({ project }: { project: Project }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const inside = [
    project.applicationCount ? plural(project.applicationCount, "app") : null,
    project.databaseCount ? plural(project.databaseCount, "database") : null,
  ].filter(Boolean);

  const remove = useMutation({
    mutationFn: () => api<void>(`/api/projects/${project.id}`, { method: "DELETE" }),
    onSuccess: async () => {
      await navigate({ to: "/projects" });
      queryClient.removeQueries({ queryKey: ["projects", project.id] });
      await queryClient.invalidateQueries();
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (confirmName === project.name) remove.mutate();
  }

  return (
    <>
      <Panel
        title="Delete this project"
        description={
          inside.length
            ? `This deletes ${inside.join(" and ")}, including their data. It cannot be undone, so you type the project name to confirm.`
            : "The project is empty. You type its name to confirm."
        }
      >
        <Button
          variant="outline"
          className="text-destructive hover:text-destructive"
          onClick={() => {
            setConfirmName("");
            setOpen(true);
          }}
        >
          <TrashIcon />
          Delete project
        </Button>
      </Panel>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Delete this project?"
        description="This deletes the project with every app and database in it, including their data. It cannot be undone."
      >
        <form className="flex flex-col gap-5" onSubmit={submit}>
          {remove.error ? <Alert>{remove.error.message}</Alert> : null}
          <Field
            label={`Type ${project.name} to confirm`}
            value={confirmName}
            onChange={(e) => setConfirmName(e.target.value)}
            autoComplete="off"
            autoFocus
          />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={confirmName !== project.name || remove.isPending}
            >
              {remove.isPending ? "Deleting…" : "Delete project"}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
