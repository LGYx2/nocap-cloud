import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, linkOptions, Outlet, useNavigate } from "@tanstack/react-router";
import type { ComponentType, ReactNode, SVGProps } from "react";
import { api } from "../api";
import { ConfirmGate } from "../components/confirm-gate";
import {
  ActivityIcon,
  ArrowLeftIcon,
  BoxIcon,
  ChevronRightIcon,
  DashboardIcon,
  DatabaseIcon,
  FolderIcon,
  GitBranchIcon,
  GlobeIcon,
  KeyIcon,
  LogOutIcon,
  MonitorIcon,
  MoonIcon,
  RocketIcon,
  SettingsIcon,
  SunIcon,
} from "../components/icons";
import {
  projectLink,
  ProjectSwitcher,
  useCurrentProject,
  usePath,
} from "../components/project-switcher";
import { cn, Logo } from "../components/ui";
import { initials } from "../lib/format";
import { mainSection, projectSection, type ProjectSection } from "../lib/project-nav";
import { meQuery, queryClient } from "../queries";
import { type Theme, useTheme } from "../theme";

type IconType = ComponentType<SVGProps<SVGSVGElement>>;

/**
 * Main pages. `short` is the label in the phone's bottom tab bar, which has room for five;
 * on phones, databases and Git providers are linked from Settings.
 */
const main = [
  { link: linkOptions({ to: "/" }), label: "Dashboard", short: "Home", icon: DashboardIcon },
  {
    link: linkOptions({ to: "/projects" }),
    label: "Projects",
    short: "Projects",
    icon: FolderIcon,
  },
  {
    link: linkOptions({ to: "/deployments", search: {} }),
    label: "Deployments",
    short: "Deploys",
    icon: RocketIcon,
  },
  { link: linkOptions({ to: "/databases", search: {} }), label: "Databases", icon: DatabaseIcon },
  {
    link: linkOptions({ to: "/monitoring", search: {} }),
    label: "Monitoring",
    short: "Monitor",
    icon: ActivityIcon,
  },
  { link: linkOptions({ to: "/git", search: {} }), label: "Git providers", icon: GitBranchIcon },
  {
    link: linkOptions({ to: "/settings" }),
    label: "Settings",
    short: "Settings",
    icon: SettingsIcon,
  },
];

/**
 * Pages of the open project. They replace the main ones while you are inside it. On phones,
 * shared variables are linked from the project's settings.
 */
const inProject: Array<{
  section: ProjectSection;
  label: string;
  short?: string;
  icon: IconType;
}> = [
  { section: "services", label: "Services", short: "Services", icon: BoxIcon },
  { section: "deployments", label: "Deployments", short: "Deploys", icon: RocketIcon },
  { section: "domains", label: "Domains", short: "Domains", icon: GlobeIcon },
  { section: "databases", label: "Databases", short: "Databases", icon: DatabaseIcon },
  { section: "monitoring", label: "Monitoring", short: "Monitor", icon: ActivityIcon },
  { section: "variables", label: "Shared variables", icon: KeyIcon },
  { section: "settings", label: "Project settings", short: "Settings", icon: SettingsIcon },
];

const themes: Array<{ value: Theme; label: string; icon: IconType }> = [
  { value: "system", label: "System", icon: MonitorIcon },
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
];

/** System, light or dark. Icons only in the sidebar, with words in Settings. */
export function ThemeSwitch({ labels = false }: { labels?: boolean }) {
  const [theme, setTheme] = useTheme();
  return (
    <div role="radiogroup" aria-label="Theme" className="inline-flex rounded-lg border p-0.5">
      {themes.map(({ value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={theme === value}
          aria-label={`${label} theme`}
          title={`${label} theme`}
          onClick={() => setTheme(value)}
          className={cn(
            "inline-flex items-center gap-[7px] rounded-md text-sm font-medium transition-colors",
            labels ? "h-8 px-3" : "p-1.5",
            theme === value
              ? "bg-foreground/10 text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Icon className="size-[15px]" />
          {labels ? label : null}
        </button>
      ))}
    </div>
  );
}

const sideLink = (active: boolean) =>
  cn(
    "flex h-[34px] shrink-0 items-center gap-2.5 px-5 text-sm transition-colors hover:text-foreground",
    active ? "font-semibold text-foreground" : "text-muted-foreground",
  );

const tabLink = (active: boolean) =>
  cn(
    "flex min-h-[54px] flex-col items-center justify-center gap-1 pt-1.5 text-[11px] font-medium",
    active ? "text-foreground" : "text-muted-foreground",
  );

/**
 * Frame for every signed-in page.
 * Desktop: a sidebar that stays put and a page that scrolls on its own. Phone: a top bar with the
 * logo and sign-out, the page in between, and a bottom tab bar, laid out around the notch and
 * home indicator so it also works as an installed app.
 */
export function AppShell() {
  const navigate = useNavigate();
  const { data: user } = useQuery(meQuery);
  const project = useCurrentProject();
  const path = usePath();

  const logout = useMutation({
    mutationFn: () => api<void>("/api/auth/logout", { method: "POST" }),
    onSettled: async () => {
      queryClient.clear();
      queryClient.setQueryData(meQuery.queryKey, null);
      await navigate({ to: "/login" });
    },
  });

  const signOut = (
    <button
      type="button"
      onClick={() => logout.mutate()}
      disabled={logout.isPending}
      aria-label="Sign out"
      title="Sign out"
      className="flex size-11 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50 md:size-8"
    >
      <LogOutIcon />
    </button>
  );

  const items = project
    ? project === "loading"
      ? []
      : inProject.map((item) => ({
          key: item.section as string,
          label: item.label,
          short: item.short,
          icon: item.icon,
          link: projectLink(project.id, item.section),
          active: projectSection(path) === item.section,
          note:
            item.section === "domains" && project.waitingDomains > 0
              ? `${project.waitingDomains} waiting`
              : null,
        }))
    : main.map((item) => ({
        key: item.link.to as string,
        label: item.label,
        short: item.short,
        icon: item.icon as IconType,
        link: item.link,
        active: mainSection(path) === item.link.to,
        note: null,
      }));
  const tabs = items.filter((item) => item.short);
  const navLabel = project ? "Project" : "Main";

  return (
    <div className="flex min-h-full flex-col bg-background md:h-dvh md:flex-row md:overflow-hidden">
      {/* Phone: top bar */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b bg-background pt-[env(safe-area-inset-top)] pr-2 pl-4 md:hidden">
        <Link to="/" className="flex h-14 items-center" aria-label="Nocap Cloud home">
          <Logo />
        </Link>
        {signOut}
      </header>

      {/* Desktop: sidebar */}
      <aside className="hidden h-full w-58 shrink-0 flex-col overflow-y-auto border-r bg-sidebar py-5 md:flex">
        <Link to="/" aria-label="Nocap Cloud home" className="mb-6 px-5">
          <Logo />
        </Link>

        {project ? (
          <Link to="/projects" className={cn(sideLink(false), "mb-2.5")}>
            <ArrowLeftIcon />
            All projects
          </Link>
        ) : null}
        <nav
          aria-label={navLabel}
          className={cn("flex flex-col", project && "border-t pt-2.5")}
          aria-busy={project === "loading"}
        >
          {items.map(({ key, label, icon: Icon, link, active, note }) => (
            <Link
              key={key}
              {...link}
              activeOptions={{ exact: true, includeSearch: true }}
              aria-current={active ? "page" : undefined}
              className={sideLink(active)}
            >
              <Icon />
              {label}
              {note ? (
                <span className="ml-auto text-[13px] font-normal text-amber-800 dark:text-amber-300">
                  {note}
                </span>
              ) : null}
            </Link>
          ))}
        </nav>

        <div className="mt-auto flex items-center justify-between px-5 pt-5 pb-4 text-sm text-muted-foreground">
          <span>Theme</span>
          <ThemeSwitch />
        </div>
        <div className="flex items-center gap-2.5 border-t px-5 pt-5">
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground"
          >
            {user ? initials(user.name) : ""}
          </span>
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block truncate text-sm font-medium">{user?.name}</span>
            <span className="block truncate text-xs text-muted-foreground">{user?.email}</span>
          </span>
          {signOut}
        </div>
      </aside>

      {/* The page. On phones it leaves room for the tab bar and the home indicator. */}
      <div className="min-w-0 flex-1 pb-[calc(4.25rem+env(safe-area-inset-bottom))] md:h-full md:overflow-y-auto md:pb-0">
        <Outlet />
      </div>

      {/* Phone: bottom tab bar */}
      <nav
        aria-label={navLabel}
        className="fixed inset-x-0 bottom-0 z-30 min-h-[63px] border-t bg-background pb-[calc(8px+env(safe-area-inset-bottom))] md:hidden"
      >
        <ul className="flex">
          {tabs.map(({ key, short, icon: Icon, link, active }) => (
            <li key={key} className="min-w-0 flex-1">
              <Link
                {...link}
                activeOptions={{ exact: true, includeSearch: true }}
                aria-current={active ? "page" : undefined}
                className={tabLink(active)}
              >
                <Icon className="size-[22px]" />
                {short}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <ConfirmGate />
    </div>
  );
}

export interface Crumb {
  label: string;
  /** Where it leads. The last one is the open page and has no link. */
  link?: ReturnType<typeof projectLink> | { to: "/settings" } | { to: "/monitoring" };
}

/**
 * Every signed-in page: the top bar with the project switcher and where you are, then the title,
 * what you can do, and the content.
 */
export function Page({
  crumbs = [],
  title,
  description,
  actions,
  heading,
  narrow = false,
  children,
}: {
  /** The pages after the switcher, the open one last. */
  crumbs?: Crumb[];
  title?: string;
  description?: ReactNode;
  actions?: ReactNode;
  /** Replaces the title, for the page of one app or database. */
  heading?: ReactNode;
  narrow?: boolean;
  children: ReactNode;
}) {
  const project = useCurrentProject();
  const path = usePath();
  const parent: Crumb["link"] | { to: "/projects" } | undefined =
    crumbs.slice(0, -1).findLast((crumb) => crumb.link)?.link ??
    (project && project !== "loading"
      ? path.startsWith("/apps/")
        ? projectLink(project.id, "services")
        : { to: "/projects" }
      : undefined);

  return (
    <>
      <header className="sticky top-[calc(3.5rem+1px+env(safe-area-inset-top))] z-20 flex h-14 items-center gap-1.5 border-b bg-background px-4 text-sm md:top-0 md:h-[57px] md:px-8">
        {parent ? (
          <Link
            {...parent}
            aria-label="Back"
            className="-ml-3 flex size-11 shrink-0 items-center justify-center text-muted-foreground md:hidden"
          >
            <ArrowLeftIcon />
          </Link>
        ) : null}
        <ProjectSwitcher />
        <nav aria-label="Breadcrumb" className="min-w-0 max-sm:shrink">
          <ol className="flex items-center gap-1.5">
            {crumbs.map((crumb, index) => {
              const last = index === crumbs.length - 1;
              return (
                <li
                  key={crumb.label}
                  className={cn("flex min-w-0 items-center gap-1.5", !last && "max-md:hidden")}
                >
                  <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  {crumb.link && !last ? (
                    <Link {...crumb.link} className="text-muted-foreground hover:text-foreground">
                      {crumb.label}
                    </Link>
                  ) : (
                    <span aria-current={last ? "page" : undefined} className="truncate font-medium">
                      {crumb.label}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>
      </header>

      <main className={cn("px-4 pt-7 pb-10 md:px-8", narrow ? "max-w-[844px]" : "max-w-[1440px]")}>
        {heading || title ? (
          <div className="mb-6 flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
            {heading ?? (
              <div className="min-w-0 flex-[1_1_16rem]">
                <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
                {description ? (
                  <p className="mt-1.5 max-w-3xl text-sm text-muted-foreground">{description}</p>
                ) : null}
              </div>
            )}
            {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
          </div>
        ) : null}
        {children}
      </main>
    </>
  );
}
