import { useQuery } from "@tanstack/react-query";
import { Link, linkOptions, useNavigate, useRouterState } from "@tanstack/react-router";
import type { Project } from "@nocap/shared";
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { monitoringPage, projectSection, type ProjectSection } from "../lib/project-nav";
import { applicationQuery, databaseQuery, incidentQuery, projectsQuery } from "../queries";
import { Dialog } from "./dialog";
import { CheckIcon, ChevronsIcon, FolderIcon, PlusIcon } from "./icons";
import { cn } from "./ui";

const ProjectForm = lazy(() =>
  import("../pages/ProjectForm").then((m) => ({ default: m.ProjectForm })),
);

type Values = Record<string, string | undefined>;

/** A value from the address of the open page: a path parameter or a search parameter. */
const useAddress = (from: "params" | "search", key: string) =>
  useRouterState({ select: (s) => (s.matches.at(-1)?.[from] as Values | undefined)?.[key] });

export const usePath = () => useRouterState({ select: (s) => s.location.pathname });

/**
 * The project the open page belongs to. An app or a database page knows it only once it has
 * loaded, and says "loading" until then.
 */
export function useCurrentProject():
  Pick<Project, "id" | "name" | "waitingDomains"> | "loading" | null {
  const projectId = useAddress("params", "projectId");
  const appId = useAddress("params", "appId");
  const databaseId = useAddress("params", "databaseId");
  const incidentId = useAddress("params", "incidentId");
  const filter = useAddress("search", "project");
  const app = useQuery({ ...applicationQuery(appId ?? ""), enabled: Boolean(appId) });
  const db = useQuery({ ...databaseQuery(databaseId ?? ""), enabled: Boolean(databaseId) });
  const incident = useQuery({ ...incidentQuery(incidentId ?? ""), enabled: Boolean(incidentId) });
  const { data: projects, isPending } = useQuery(projectsQuery);

  const id =
    projectId ??
    app.data?.projectId ??
    db.data?.projectId ??
    incident.data?.incident.projectId ??
    filter;
  if (!id) {
    return (appId && app.isPending) ||
      (databaseId && db.isPending) ||
      (incidentId && incident.isPending)
      ? "loading"
      : null;
  }
  return projects?.find((p) => p.id === id) ?? (isPending ? "loading" : null);
}

/** The address of a page inside a project. */
export function projectLink(project: string, section: ProjectSection) {
  switch (section) {
    case "deployments":
      return linkOptions({ to: "/deployments", search: { project } });
    case "databases":
      return linkOptions({ to: "/databases", search: { project } });
    case "monitoring":
      return linkOptions({ to: "/monitoring", search: { project } });
    case "domains":
      return linkOptions({ to: "/projects/$projectId/domains", params: { projectId: project } });
    case "variables":
      return linkOptions({ to: "/projects/$projectId/variables", params: { projectId: project } });
    case "settings":
      return linkOptions({ to: "/projects/$projectId/settings", params: { projectId: project } });
    default:
      return linkOptions({ to: "/projects/$projectId", params: { projectId: project } });
  }
}

function Tile({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary text-[13px] text-primary-foreground uppercase"
    >
      {children}
    </span>
  );
}

const item =
  "flex min-h-[38px] w-full items-center gap-2.5 px-3 text-left hover:bg-accent focus-visible:bg-accent";

/**
 * First in the top bar of every page. Picking another project keeps you on the same page of it,
 * so you can compare the deployments or the databases of two projects.
 */
export function ProjectSwitcher() {
  const current = useCurrentProject();
  const { data: projects = [] } = useQuery(projectsQuery);
  const path = usePath();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const project = current === "loading" ? null : current;
  const section = projectSection(path);
  const monitoring = monitoringPage(path);
  const everything =
    monitoring ??
    (section === "deployments" || section === "databases" || section === "monitoring"
      ? (`/${section}` as const)
      : "/projects");

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div ref={box} className="relative min-w-0">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-label={`Switch project, now ${project?.name ?? "all projects"}`}
        onClick={() => setOpen((value) => !value)}
        className="flex h-10 max-w-full items-center gap-2.5 rounded-lg border border-input bg-card pr-3 pl-2 text-sm font-semibold hover:bg-accent"
      >
        <Tile>{project ? project.name[0] : <FolderIcon className="size-3.5" />}</Tile>
        <span className="truncate">
          {current === "loading" ? "Loading…" : (project?.name ?? "All projects")}
        </span>
        <ChevronsIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </button>

      {open ? (
        <div className="absolute top-full left-0 z-40 mt-1.5 w-65 rounded-xl border bg-card py-1.5 text-sm shadow-lg">
          <ul className="max-h-72 overflow-y-auto">
            {projects.map((p) => (
              <li key={p.id}>
                <Link
                  {...(monitoring
                    ? linkOptions({ to: monitoring, search: { project: p.id } })
                    : projectLink(p.id, section))}
                  onClick={() => setOpen(false)}
                  className={cn(item, p.id === project?.id && "font-semibold")}
                >
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  {p.id === project?.id ? <CheckIcon /> : null}
                </Link>
              </li>
            ))}
          </ul>
          <div className={cn(projects.length > 0 && "mt-1.5 border-t pt-1.5")}>
            <Link
              to={everything}
              search={{}}
              onClick={() => setOpen(false)}
              className={cn(item, !current && "font-semibold")}
            >
              <span className="flex-1">All projects</span>
              {current ? null : <CheckIcon />}
            </Link>
            <button
              type="button"
              className={item}
              onClick={() => {
                setOpen(false);
                setCreating(true);
              }}
            >
              <span className="flex-1">New project</span>
              <PlusIcon className="size-4 text-muted-foreground" />
            </button>
          </div>
        </div>
      ) : null}

      <Dialog
        open={creating}
        onClose={() => setCreating(false)}
        title="New project"
        description="Give it a name you will recognise. You can change it later."
      >
        <Suspense fallback={<div className="h-48" />}>
          <ProjectForm
            onCancel={() => setCreating(false)}
            onDone={async (created) => {
              setCreating(false);
              await navigate({ to: "/projects/$projectId", params: { projectId: created.id } });
            }}
          />
        </Suspense>
      </Dialog>
    </div>
  );
}
