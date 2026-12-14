import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Application, Domain } from "@nocap/shared";
import { type FormEvent, useId, useState } from "react";
import { api, ApiRequestError, DEMO } from "../api";
import { plural, timeAgo } from "../lib/format";
import { domainsQuery, queryClient, refreshApps } from "../queries";
import { BrandIcon } from "./brand";
import { BoxIcon, ExternalLinkIcon, LockIcon, PlusIcon, TrashIcon } from "./icons";
import { Panel } from "./panel";
import { Alert, Button, cn, Field, selectClass } from "./ui";

/** An app's address. The demo's sample addresses lead nowhere, so there it is only text. */
export function DomainLink({ hostname, className }: { hostname: string; className?: string }) {
  if (DEMO) return <span className={cn("truncate", className)}>{hostname}</span>;
  return (
    <a
      href={`https://${hostname}`}
      target="_blank"
      rel="noreferrer"
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 underline underline-offset-4 hover:no-underline",
        className,
      )}
    >
      <span className="truncate">{hostname}</span>
      <ExternalLinkIcon className="size-3 shrink-0 text-muted-foreground" />
    </a>
  );
}

async function refreshDomains(appId: string) {
  await queryClient.invalidateQueries({ queryKey: domainsQuery(appId).queryKey });
  await refreshApps(appId);
}

/** Adds a domain. With more than one app it asks which one the domain opens. */
export function AddDomain({ apps }: { apps: Application[] }) {
  const id = useId();
  const [hostname, setHostname] = useState("");
  const [picked, setPicked] = useState("");
  const target = apps.some((app) => app.id === picked) ? picked : (apps[0]?.id ?? "");

  const add = useMutation({
    mutationFn: (appId: string) =>
      api<{ domain: Domain }>(`/api/applications/${appId}/domains`, {
        method: "POST",
        body: { hostname },
      }),
    onSuccess: async (_, appId) => {
      setHostname("");
      await refreshDomains(appId);
    },
  });
  const fieldError = add.error instanceof ApiRequestError ? add.error.fields.hostname : undefined;

  function submit(event: FormEvent) {
    event.preventDefault();
    add.mutate(target);
  }

  return (
    <Panel
      title="Add a domain"
      description="Nocap routes the domain to the app and gets a free HTTPS certificate from Let's Encrypt."
    >
      <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <Field
          label="Domain"
          className="flex-1"
          placeholder="app.example.com"
          value={hostname}
          onChange={(e) => setHostname(e.target.value)}
          error={fieldError}
          autoComplete="off"
          spellCheck={false}
        />
        {apps.length > 1 ? (
          <div className="flex flex-col gap-2 sm:w-52">
            <label htmlFor={id} className="text-sm leading-none font-medium">
              Opens
            </label>
            <select
              id={id}
              value={target}
              onChange={(e) => setPicked(e.target.value)}
              className={selectClass}
            >
              {apps.map((app) => (
                <option key={app.id} value={app.id}>
                  {app.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <Button type="submit" className="sm:mt-[1.375rem]" disabled={!hostname || add.isPending}>
          <PlusIcon />
          Add
        </Button>
      </form>
      {add.error && !fieldError ? (
        <div className="mt-3">
          <Alert>{add.error.message}</Alert>
        </div>
      ) : null}
    </Panel>
  );
}

/** The domains of one app. On the project's page the title leads to the app. */
export function AppDomains({ app, link = false }: { app: Application; link?: boolean }) {
  const { data: domains = [], isPending, error } = useQuery(domainsQuery(app.id));
  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/api/domains/${id}`, { method: "DELETE" }),
    onSuccess: () => refreshDomains(app.id),
  });

  return (
    <section className="rounded-2xl border bg-card px-5">
      <div className="flex items-center gap-2.5 py-4">
        {app.stack ? <BrandIcon name={app.stack} className="size-5" /> : <BoxIcon />}
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
          {link ? (
            <Link to="/apps/$appId" params={{ appId: app.id }} className="hover:underline">
              {app.name}
            </Link>
          ) : (
            app.name
          )}
        </h2>
        {isPending ? null : (
          <span className="text-[13px] text-muted-foreground">
            {plural(domains.length, "domain")}
          </span>
        )}
      </div>
      {error || remove.error ? (
        <div className="pb-4">
          <Alert>{(error ?? remove.error)?.message}</Alert>
        </div>
      ) : null}
      {isPending ? (
        <div className="mb-5 h-10 animate-pulse rounded-lg bg-muted/50" />
      ) : domains.length === 0 ? (
        <p className="border-t py-4 text-sm text-muted-foreground">
          No domain. The app runs, but only other apps on the server can reach it.
        </p>
      ) : (
        <ul className="divide-y border-t">
          {domains.map((domain) => (
            <li key={domain.id} className="flex items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="flex min-w-0 text-sm font-medium">
                  <DomainLink hostname={domain.hostname} />
                </p>
                <p className="text-[13px] text-muted-foreground">
                  {DEMO ? "Sample domain in the demo, added" : "Added"} {timeAgo(domain.createdAt)}
                </p>
              </div>
              {domain.https ? (
                <span className="inline-flex items-center gap-1.5 text-[13px]">
                  <LockIcon className="size-3.5" />
                  HTTPS
                </span>
              ) : null}
              <Button
                variant="ghost"
                aria-label={`Remove ${domain.hostname}`}
                title="Remove"
                onClick={() => remove.mutate(domain.id)}
                disabled={remove.isPending}
                className="px-2.5 text-muted-foreground hover:text-destructive"
              >
                <TrashIcon />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The DNS record to create, the same for every domain. */
export function DnsHelp() {
  return (
    <Panel
      title="Point your DNS here"
      description="Before adding a domain, create this record where you bought it."
      className="self-start"
    >
      <dl className="space-y-3 rounded-lg border p-3 font-mono text-xs">
        {[
          ["Type", "A"],
          ["Name", "app"],
          ["Value", "your server's IP"],
        ].map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-[13px] text-muted-foreground">
        Changes to domains apply on the next deployment. The certificate is issued on the first
        visit, which can take a few seconds.
      </p>
    </Panel>
  );
}
