import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { AddressCheckInput, UptimeOverview, UptimeTarget } from "@nocap/shared";
import { type FormEvent, type ReactNode, useState } from "react";
import { api, ApiRequestError } from "../api";
import { BrandIcon } from "../components/brand";
import { Dialog } from "../components/dialog";
import { BoxIcon, GlobeIcon, LockIcon, PlusIcon, TrashIcon } from "../components/icons";
import { MonitoringTabs } from "../components/monitoring-tabs";
import { Panel } from "../components/panel";
import { ProjectFilter } from "../components/project-filter";
import { Alert, Button, cn, Field, Select } from "../components/ui";
import { plural } from "../lib/format";
import { certificatesQuery, queryClient, refreshApps, uptimeQuery } from "../queries";
import { Page } from "./AppShell";

type AppRow = UptimeOverview["apps"][number];

const EVERY = [
  [1, "Every minute"],
  [5, "Every 5 minutes"],
  [15, "Every 15 minutes"],
  [60, "Every hour"],
] as const;

const refreshUptime = () => queryClient.invalidateQueries({ queryKey: ["monitoring", "uptime"] });

/** Days are counted in UTC, so they are named in UTC too. */
const dayName = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });

/** Did everything answer, day by day, and are the certificates fine. */
export function MonitoringUptimePage() {
  const { project } = useSearch({ from: "/app/monitoring/uptime" });
  const navigate = useNavigate({ from: "/monitoring/uptime" });
  const { data, error, isPending } = useQuery(uptimeQuery(project));
  const [editing, setEditing] = useState<AppRow>();

  return (
    <Page
      crumbs={[{ label: "Monitoring" }]}
      title="Monitoring"
      description="Nocap asks each app for an answer. Two misses in a row open an incident."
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
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-5">
            <Panel title="Apps" description="The last 30 days, one bar for each day.">
              {data.apps.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Nothing to check yet. Deploy an app first.
                </p>
              ) : (
                <ul className="divide-y border-t">
                  {data.apps.map((app) => (
                    <Target
                      key={app.id}
                      target={app}
                      icon={
                        app.stack ? (
                          <BrandIcon name={app.stack} className="size-[22px]" />
                        ) : (
                          <BoxIcon className="size-[22px] text-muted-foreground" />
                        )
                      }
                      name={
                        <Link
                          to="/apps/$appId"
                          params={{ appId: app.id }}
                          className="underline underline-offset-4"
                        >
                          {app.name}
                        </Link>
                      }
                      detail={
                        <>
                          <code className="text-xs">{app.healthPath}</code> every minute
                        </>
                      }
                      action={
                        <Button
                          variant="outline"
                          aria-label={`Edit the check of ${app.name}`}
                          onClick={() => setEditing(app)}
                        >
                          Edit
                        </Button>
                      }
                    />
                  ))}
                </ul>
              )}
            </Panel>
            {data.addresses.length > 0 ? <Addresses addresses={data.addresses} /> : null}
            <AddAddress key={project} project={project} />
          </div>
          <CertificatesPanel project={project} />
        </div>
      )}
      <Dialog
        open={Boolean(editing)}
        onClose={() => setEditing(undefined)}
        title={`Check of ${editing?.name ?? ""}`}
        description="Nocap asks for this page once a minute. Any answer below 500 counts as up."
      >
        {editing ? <HealthForm app={editing} onDone={() => setEditing(undefined)} /> : null}
      </Dialog>
    </Page>
  );
}

/** One app or address: how it is doing, and 30 bars. */
function Target({
  target,
  icon,
  name,
  detail,
  action,
}: {
  target: UptimeTarget;
  icon: ReactNode;
  name: ReactNode;
  detail: ReactNode;
  action: ReactNode;
}) {
  return (
    <li className="py-3.5 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {icon}
        <div className="min-w-0 flex-1 basis-40 text-sm">
          <p className="truncate font-medium">{name}</p>
          <p className="mt-0.5 truncate text-[13px] text-muted-foreground">{detail}</p>
        </div>
        <div className="flex items-center gap-4 text-[13px] whitespace-nowrap text-muted-foreground tabular-nums max-sm:w-full">
          <span>{target.uptime != null ? `${target.uptime}% up` : "No checks yet"}</span>
          {target.responseMs != null ? <span>Answers in {target.responseMs} ms</span> : null}
          <span className="text-foreground max-sm:ml-auto">{action}</span>
        </div>
      </div>
      <Days days={target.days} />
    </li>
  );
}

function Days({ days }: { days: UptimeTarget["days"] }) {
  const missed = days.filter((d) => d.up != null && d.up < 1).length;
  return (
    <div
      role="img"
      aria-label={`The last 30 days: ${
        missed === 0 ? "nothing missed" : `${plural(missed, "day")} with missed checks`
      }`}
      className="mt-3 flex h-6 gap-[3px]"
    >
      {days.map(({ day, up }) => (
        <span
          key={day}
          title={`${dayName(day)}: ${
            up == null
              ? "no checks"
              : up === 1
                ? "always up"
                : `${Math.floor(up * 10_000) / 100}% up`
          }`}
          className={cn(
            "min-w-0 flex-1 rounded-[3px]",
            up == null ? "bg-muted" : up === 1 ? "bg-live/55" : "bg-destructive",
          )}
        />
      ))}
    </div>
  );
}

function Addresses({ addresses }: { addresses: UptimeOverview["addresses"] }) {
  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/api/monitoring/addresses/${id}`, { method: "DELETE" }),
    onSuccess: refreshUptime,
  });
  return (
    <Panel title="Other addresses">
      {remove.error ? <Alert>{remove.error.message}</Alert> : null}
      <ul className="divide-y border-t">
        {addresses.map((check) => {
          const name = check.url.replace(/^https?:\/\//, "");
          return (
            <Target
              key={check.id}
              target={check}
              icon={<GlobeIcon className="size-[22px] text-muted-foreground" />}
              name={name}
              detail={EVERY.find(([minutes]) => minutes === check.everyMinutes)?.[1]}
              action={
                <Button
                  variant="outline"
                  className="px-2.5"
                  aria-label={`Stop checking ${name}`}
                  title="Stop checking"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(check.id)}
                >
                  <TrashIcon />
                </Button>
              }
            />
          );
        })}
      </ul>
    </Panel>
  );
}

function AddAddress({ project }: { project?: string }) {
  const [url, setUrl] = useState("");
  const [every, setEvery] = useState(1);
  const add = useMutation({
    mutationFn: () =>
      api("/api/monitoring/addresses", {
        method: "POST",
        body: {
          url: url.trim(),
          everyMinutes: every as AddressCheckInput["everyMinutes"],
          projectId: project,
        } satisfies AddressCheckInput,
      }),
    onSuccess: async () => {
      setUrl("");
      await refreshUptime();
    },
  });
  const fieldError = add.error instanceof ApiRequestError ? add.error.fields.url : undefined;
  return (
    <Panel
      title="Check another address"
      description="A site or an API on another server works too."
    >
      <form
        className="flex flex-wrap items-start gap-4"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (url.trim()) add.mutate();
        }}
      >
        <Field
          label="Address"
          placeholder="https://example.com/health"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          error={fieldError}
          className="min-w-0 flex-[2_1_220px]"
          inputMode="url"
          spellCheck={false}
          autoComplete="off"
        />
        <Select
          label="How often"
          value={every}
          onChange={(e) => setEvery(Number(e.target.value))}
          className="flex-[1_1_150px]"
        >
          {EVERY.map(([minutes, label]) => (
            <option key={minutes} value={minutes}>
              {label}
            </option>
          ))}
        </Select>
        <Button type="submit" className="mt-[22px]" disabled={!url.trim() || add.isPending}>
          <PlusIcon />
          Add check
        </Button>
      </form>
      {add.error && !fieldError ? (
        <div className="mt-4">
          <Alert>{add.error.message}</Alert>
        </div>
      ) : null}
    </Panel>
  );
}

function HealthForm({ app, onDone }: { app: AppRow; onDone: () => void }) {
  const [path, setPath] = useState(app.healthPath);
  const save = useMutation({
    mutationFn: () =>
      api(`/api/applications/${app.id}`, { method: "PATCH", body: { healthPath: path.trim() } }),
    onSuccess: async () => {
      await Promise.all([refreshUptime(), refreshApps(app.id)]);
      onDone();
    },
  });
  const fieldError =
    save.error instanceof ApiRequestError ? save.error.fields.healthPath : undefined;
  return (
    <form
      className="mt-5 space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <Field
        label="Page to ask for"
        value={path}
        onChange={(e) => setPath(e.target.value)}
        error={fieldError}
        hint="A page that also checks the database, like /health, says more than the first page."
        spellCheck={false}
        autoComplete="off"
      />
      {save.error && !fieldError ? <Alert>{save.error.message}</Alert> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={!path.trim() || save.isPending}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}

function CertificatesPanel({ project }: { project?: string }) {
  const { data, error, isPending } = useQuery(certificatesQuery(project));
  return (
    <Panel title="Certificates">
      {error ? (
        <Alert>{error.message}</Alert>
      ) : isPending ? (
        <p className="text-sm text-muted-foreground" aria-busy="true">
          Asking each domain…
        </p>
      ) : data.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No domains with HTTPS yet. A certificate is created when you add one.
        </p>
      ) : (
        <ul className="divide-y border-t">
          {data.map((cert) => {
            // Traefik renews a month before the end, so less than that means it did not work.
            const late = cert.daysLeft != null && cert.daysLeft < 21;
            return (
              <li key={cert.hostname} className="flex items-center gap-3.5 py-3 last:pb-0">
                <LockIcon
                  className={cn(
                    "size-[18px] shrink-0",
                    cert.daysLeft == null || late ? "text-destructive" : "text-muted-foreground",
                  )}
                />
                <div className="min-w-0 text-[13px] text-muted-foreground">
                  <p className="text-sm font-medium break-words text-foreground">{cert.hostname}</p>
                  {cert.daysLeft == null ? (
                    <p className="mt-0.5 text-destructive">{cert.error}</p>
                  ) : (
                    <>
                      <p className="mt-0.5">{late ? "It was not renewed" : "Renews by itself"}</p>
                      <p className={cn("mt-1 tabular-nums", late && "text-destructive")}>
                        {plural(cert.daysLeft, "day")} left
                      </p>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
