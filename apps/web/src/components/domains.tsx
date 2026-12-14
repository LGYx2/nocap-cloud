import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Application, Domain } from "@nocap/shared";
import { type FormEvent, useId, useState } from "react";
import { api, ApiRequestError, DEMO } from "../api";
import { domainState, recordName } from "../lib/domains";
import { plural, timeAgo } from "../lib/format";
import { domainsQuery, queryClient, refreshApps, settingsQuery } from "../queries";
import { BrandIcon } from "./brand";
import { Dialog } from "./dialog";
import {
  BoxIcon,
  ClockIcon,
  ExternalLinkIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
} from "./icons";
import { CopyButton, Panel } from "./panel";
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
  const [www, setWww] = useState(true);
  const target = apps.some((app) => app.id === picked) ? picked : (apps[0]?.id ?? "");
  // Only the domain itself has a www that people type, not a name under it.
  const canHaveWww = !hostname.trim() || recordName(hostname.trim()) === "@";

  const add = useMutation({
    mutationFn: (appId: string) =>
      api<{ domain: Domain }>(`/api/applications/${appId}/domains`, {
        method: "POST",
        body: { hostname, www: www && canHaveWww },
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
    <Panel title="Add a domain">
      <form onSubmit={submit}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
          <Field
            label="Domain"
            className="flex-1"
            placeholder="example.com"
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
            {add.isPending ? "Adding" : "Add"}
          </Button>
        </div>
        <label
          className={cn(
            "mt-3 inline-flex items-center gap-2 text-sm",
            !canHaveWww && "text-muted-foreground",
          )}
        >
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={www && canHaveWww}
            disabled={!canHaveWww}
            onChange={(e) => setWww(e.target.checked)}
          />
          Also add www and redirect it
        </label>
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
  const main = domains.find((domain) => !domain.redirectTo);

  return (
    <section className="rounded-2xl border bg-card px-5">
      <div className="flex items-center gap-2.5 py-4">
        {!link ? null : app.stack ? <BrandIcon name={app.stack} className="size-5" /> : <BoxIcon />}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">
            {link ? (
              <Link to="/apps/$appId" params={{ appId: app.id }} className="hover:underline">
                {app.name}
              </Link>
            ) : (
              "Domains"
            )}
          </h2>
          {link ? null : (
            <p className="mt-1 text-sm text-muted-foreground">
              Changes apply right away, without a new deploy.
            </p>
          )}
        </div>
        {isPending || !link ? null : (
          <span className="text-[13px] text-muted-foreground">
            {plural(domains.length, "domain")}
          </span>
        )}
      </div>
      {error ? (
        <div className="pb-4">
          <Alert>{error.message}</Alert>
        </div>
      ) : null}
      {isPending ? (
        <div className="mb-5 h-10 animate-pulse rounded-lg bg-muted/50" />
      ) : domains.length === 0 ? (
        <p className="border-t py-4 text-sm text-muted-foreground">
          No domain. The app runs, but only other apps in the project can reach it.
        </p>
      ) : (
        <ul className="divide-y border-t">
          {domains.map((domain) => (
            <DomainRow
              key={domain.id}
              domain={domain}
              main={domain.id === main?.id}
              others={domains.filter((d) => d.id !== domain.id)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

const STATE_TEXT = {
  live: "Live with HTTPS",
  issuing: "Getting HTTPS",
  waiting: "Waiting for DNS",
};

function DomainRow({ domain, main, others }: { domain: Domain; main: boolean; others: Domain[] }) {
  const [editing, setEditing] = useState(false);
  const state = domainState(domain);
  const Icon = state === "live" ? LockIcon : ClockIcon;

  return (
    <li className="py-3">
      <div className="flex items-center gap-x-3.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3.5 gap-y-0.5">
          <div className="min-w-0 flex-[1_1_12rem]">
            <p className="flex min-w-0 text-sm font-medium">
              {state === "waiting" ? (
                <span className="truncate">{domain.hostname}</span>
              ) : (
                <DomainLink hostname={domain.hostname} />
              )}
            </p>
            <p className="truncate text-[13px] text-muted-foreground">
              {domain.redirectTo
                ? `Redirects to ${domain.redirectTo}`
                : main
                  ? "Main domain"
                  : "Opens the app"}
            </p>
          </div>
          <span
            className={cn(
              "inline-flex items-center gap-1.5 text-[13px]",
              state !== "live" && "text-amber-800 dark:text-amber-300",
            )}
          >
            <Icon className="size-3.5" />
            {STATE_TEXT[state]}
          </span>
        </div>
        <Button
          variant="ghost"
          aria-label={`Edit ${domain.hostname}`}
          title="Edit"
          onClick={() => setEditing(true)}
          className="px-2.5 text-muted-foreground"
        >
          <PencilIcon />
        </Button>
      </div>
      {state === "live" ? null : <DnsRecord domain={domain} />}
      {editing ? (
        <EditDomain domain={domain} others={others} onClose={() => setEditing(false)} />
      ) : null}
    </li>
  );
}

const RECORD_CELL = "flex items-center gap-2 px-3 py-2 sm:table-cell";
const CELL_LABEL = "w-14 shrink-0 text-[13px] text-muted-foreground sm:hidden";

/** What is missing for a domain to work, and a button to look again. */
function DnsRecord({ domain }: { domain: Domain }) {
  const { data: settings } = useQuery(settingsQuery);
  const check = useMutation({
    mutationFn: () =>
      api<{ domain: Domain }>(`/api/domains/${domain.id}/check`, { method: "POST" }),
    onSuccess: () => refreshDomains(domain.applicationId),
  });
  const ip = settings?.serverIp;
  const waiting = !domain.pointsHere;
  const cells: Array<{ title: string; value: string; copy: boolean }> = [
    { title: "Type", value: ip?.includes(":") ? "AAAA" : "A", copy: false },
    { title: "Name", value: recordName(domain.hostname), copy: true },
    { title: "Value", value: ip ?? "your server's IP", copy: Boolean(ip) },
  ];

  return (
    <div className="mt-3 mb-1.5 space-y-3">
      <p className="text-sm text-muted-foreground">
        {waiting ? (
          domain.pointsTo ? (
            <>
              This domain still points to{" "}
              <code className="font-mono text-[12.5px]">{domain.pointsTo}</code>. Change the record
              to this:
            </>
          ) : (
            "Create this record where you bought the domain:"
          )
        ) : domain.ipv6 ? (
          <>
            The domain points here, but it also has an AAAA record to{" "}
            <code className="font-mono text-[12.5px] break-all">{domain.ipv6}</code>. If that is not
            this server, remove it, or the certificate cannot be issued.
          </>
        ) : (
          "The domain points here. The certificate can take a few minutes."
        )}
      </p>
      {waiting ? (
        <div className="overflow-hidden rounded-lg border">
          <table
            className="block w-full text-left text-[13px] sm:table"
            aria-label={`DNS record for ${domain.hostname}`}
          >
            <thead className="hidden border-b text-muted-foreground sm:table-header-group">
              <tr>
                {["Type", "Name", "Value", "Status"].map((title) => (
                  <th key={title} scope="col" className="px-3 py-2 font-medium">
                    {title}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="block sm:table-row-group">
              <tr className="block sm:table-row">
                {cells.map(({ title, value, copy }) => (
                  <td key={title} className={RECORD_CELL}>
                    <span className={CELL_LABEL}>{title}</span>
                    <span className="inline-flex items-center gap-2.5">
                      <span className="font-mono text-[12.5px]">{value}</span>
                      {copy ? (
                        <CopyButton value={value} className="h-7! px-2! text-[12.5px]!" />
                      ) : null}
                    </span>
                  </td>
                ))}
                <td className={RECORD_CELL}>
                  <span className={CELL_LABEL}>Status</span>
                  {domain.pointsTo ? "Points somewhere else" : "Not found yet"}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button variant="outline" onClick={() => check.mutate()} disabled={check.isPending}>
          <RefreshIcon className={cn("size-4", check.isPending && "animate-spin")} />
          Check now
        </Button>
        <span className="text-[13px] text-muted-foreground" role="status">
          {check.isPending
            ? "Checking"
            : domain.checkedAt
              ? `Last checked ${timeAgo(domain.checkedAt)}`
              : "Not checked yet"}
        </span>
      </div>
      {check.error ? <Alert>{check.error.message}</Alert> : null}
    </div>
  );
}

/** Changes what a domain does, or removes it. */
function EditDomain({
  domain,
  others,
  onClose,
}: {
  domain: Domain;
  others: Domain[];
  onClose: () => void;
}) {
  const id = useId();
  const [redirectTo, setRedirectTo] = useState(domain.redirectTo ?? "");
  const leadsHere = others.some((d) => d.redirectTo === domain.hostname);
  const targets = leadsHere ? [] : others.filter((d) => !d.redirectTo);
  const done = async () => {
    onClose();
    await refreshDomains(domain.applicationId);
  };
  const save = useMutation({
    mutationFn: () =>
      api(`/api/domains/${domain.id}`, {
        method: "PATCH",
        body: { redirectTo: redirectTo || null },
      }),
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/api/domains/${domain.id}`, { method: "DELETE" }),
    onSuccess: done,
  });
  const error = save.error ?? remove.error;
  const pending = save.isPending || remove.isPending;

  return (
    <Dialog open onClose={onClose} title={domain.hostname}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <div className="flex flex-col gap-2">
          <label htmlFor={id} className="text-sm leading-none font-medium">
            This domain
          </label>
          <select
            id={id}
            value={redirectTo}
            onChange={(e) => setRedirectTo(e.target.value)}
            className={selectClass}
          >
            <option value="">Opens the app</option>
            {targets.map((d) => (
              <option key={d.id} value={d.hostname}>
                Redirects to {d.hostname}
              </option>
            ))}
          </select>
          {leadsHere ? (
            <p className="text-[13px] text-muted-foreground">
              Another domain redirects here, so this one has to open the app.
            </p>
          ) : null}
        </div>
        {error ? <Alert>{error.message}</Alert> : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            className="mr-auto text-destructive"
            disabled={pending}
            onClick={() => remove.mutate()}
          >
            <TrashIcon />
            Remove
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || redirectTo === (domain.redirectTo ?? "")}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const MOVING = [
  ["Add the domain here first", "Visitors still see the old host. Nothing changes for them yet."],
  ["Change the DNS record", "Visitors move over as the change spreads."],
  [
    "Keep the old host for a while",
    "Turn it off when the domain is live here and its traffic has stopped.",
  ],
] as const;

/** How to bring a site that already has visitors. */
export function MovingGuide() {
  return (
    <Panel title="Moving a live site" className="self-start">
      <ol className="space-y-3.5 text-sm">
        {MOVING.map(([title, text], i) => (
          <li key={title} className="flex gap-2.5">
            <span className="w-3.5 shrink-0 text-muted-foreground">{i + 1}</span>
            <span>
              <span className="block font-medium">{title}</span>
              <span className="text-muted-foreground">{text}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-4.5 border-t pt-4 text-sm text-muted-foreground">
        The certificate is issued after the record points here, so HTTPS can take a few minutes the
        first time.
      </p>
    </Panel>
  );
}
