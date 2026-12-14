import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import type { IncidentEvent, IncidentReport } from "@nocap/shared";
import { type ReactNode, useId, useState } from "react";
import { api } from "../api";
import { DownloadIcon } from "../components/icons";
import { Panel } from "../components/panel";
import { projectLink } from "../components/project-switcher";
import { downloadLog, LogText } from "../components/terminal";
import { Alert, Button, buttonLink, cn } from "../components/ui";
import { clockTime, dayLabel, formatDuration, plural } from "../lib/format";
import { highlightLine } from "../lib/highlight";
import { incidentQuery, queryClient } from "../queries";
import { Page } from "./AppShell";

const DOT: Record<IncidentEvent["tone"], string> = {
  bad: "bg-destructive",
  warn: "bg-busy",
  good: "bg-live",
  plain: "bg-muted-foreground",
};

/** Something that happened, like a failed deployment, and not a state with a beginning and an end. */
const isMoment = ({ incident }: IncidentReport) => incident.startedAt === incident.resolvedAt;

function whenText(report: IncidentReport): string {
  const { startedAt, resolvedAt } = report.incident;
  const day = dayLabel(startedAt);
  if (isMoment(report)) return `${day} at ${clockTime(startedAt)}.`;
  if (!resolvedAt) return `${day}, since ${clockTime(startedAt)}. It is still going on.`;
  const last = dayLabel(resolvedAt);
  return `${day}, from ${clockTime(startedAt)} to ${last === day ? "" : `${last} `}${clockTime(resolvedAt)}. It is working again.`;
}

/** What happened in one incident, step by step, with the log of those minutes. */
export function IncidentPage() {
  const { incidentId } = useParams({ from: "/app/monitoring/incidents/$incidentId" });
  const { data, error, isPending } = useQuery(incidentQuery(incidentId));
  const projectId = data?.incident.projectId;

  return (
    <Page
      crumbs={[
        {
          label: "Monitoring",
          link: projectId ? projectLink(projectId, "monitoring") : { to: "/monitoring" },
        },
        { label: "Incident" },
      ]}
      title={data?.incident.title ?? "Incident"}
      description={data ? whenText(data) : undefined}
      actions={
        data ? (
          <Button variant="outline" onClick={() => downloadLog("nocap-incident", reportText(data))}>
            <DownloadIcon /> Download report
          </Button>
        ) : null
      }
    >
      {error ? (
        <Alert>{error.message}</Alert>
      ) : isPending ? (
        <div className="h-64 animate-pulse rounded-2xl bg-muted/50" aria-busy="true" />
      ) : (
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-5">
            <Panel title="What happened">
              <ol className="divide-y border-t">
                {data.events.map((event, i) => (
                  <li key={i} className="flex items-start gap-5 py-3 text-sm last:pb-0">
                    <time
                      dateTime={event.at}
                      className="w-10 shrink-0 text-muted-foreground tabular-nums"
                    >
                      {clockTime(event.at)}
                    </time>
                    <span
                      aria-hidden="true"
                      className={cn("mt-1.5 size-2 shrink-0 rounded-full", DOT[event.tone])}
                    />
                    <div className="min-w-0">
                      <p className="font-medium">{event.title}</p>
                      {event.detail ? (
                        <p className="mt-0.5 break-words text-muted-foreground">{event.detail}</p>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ol>
            </Panel>
            {!data.app ? null : data.incident.kind === "deploy_failed" ? (
              <Panel title="Build log" description="Every deployment keeps its own log.">
                <Link
                  to="/apps/$appId"
                  params={{ appId: data.app.id }}
                  search={{ tab: "deployments" }}
                  className={buttonLink}
                >
                  See the deployments
                </Link>
              </Panel>
            ) : (
              <IncidentLog report={data} />
            )}
          </div>
          <div className="min-w-0 space-y-5">
            <Cause report={data} />
            <Details report={data} />
            <Note key={incidentId} id={incidentId} note={data.note} />
          </div>
        </div>
      )}
    </Page>
  );
}

/** Shown only when the readings point somewhere. A wrong guess costs more time than none. */
function Cause({ report: { app, memoryFull, deployment, incident } }: { report: IncidentReport }) {
  if (!app || incident.kind === "deploy_failed") return null;
  if (memoryFull) {
    return (
      <Panel
        title="Probable cause"
        description={`The memory limit of ${app.name} looks too low for what it does.`}
      >
        <Link
          to="/apps/$appId"
          params={{ appId: app.id }}
          search={{ tab: "settings" }}
          className={buttonLink}
        >
          Change the limit
        </Link>
      </Panel>
    );
  }
  if (!deployment) return null;
  const minutes = Math.round((Date.parse(incident.startedAt) - Date.parse(deployment.at)) / 60_000);
  return (
    <Panel
      title="Probable cause"
      description={`It started ${minutes < 1 ? "right" : plural(minutes, "minute")} after a new version went live.`}
    >
      <Link
        to="/apps/$appId"
        params={{ appId: app.id }}
        search={{ tab: "deployments", deployment: deployment.id }}
        className={buttonLink}
      >
        See that deployment
      </Link>
    </Panel>
  );
}

function Details({ report }: { report: IncidentReport }) {
  const { app, incident, missed, deployment } = report;
  const end = incident.resolvedAt ? Date.parse(incident.resolvedAt) : Date.now();
  const rows: Array<[string, ReactNode]> = [];
  if (app) {
    rows.push([
      "App",
      <Link
        key="app"
        to="/apps/$appId"
        params={{ appId: app.id }}
        className="underline underline-offset-4"
      >
        {app.name}
      </Link>,
    ]);
  }
  if (!isMoment(report)) {
    const down = incident.kind === "app_down" || incident.kind === "address_down";
    rows.push([
      down ? "Down for" : "Lasted",
      formatDuration(end - Date.parse(incident.startedAt)) + (incident.resolvedAt ? "" : " so far"),
    ]);
  }
  if (missed != null) rows.push(["Checks missed", String(missed)]);
  if (app && incident.kind !== "deploy_failed") {
    rows.push(["Deployed before it", deployment ? "Yes" : "No"]);
  }
  if (rows.length === 0) return null;
  return (
    <Panel title="Details">
      <dl className="divide-y border-t text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4 py-2.5 last:pb-0">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 text-right break-words tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

const TIME = new Intl.DateTimeFormat("en-GB", { timeStyle: "medium" });

function IncidentLog({ report }: { report: IncidentReport }) {
  const { app, lines, incident, cut } = report;
  const rows = lines.map((line) => ({ at: line.at, ...highlightLine(line.text) }));
  const errors = rows.filter((row) => row.kind === "error").length;
  return (
    <section className="rounded-2xl border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">Log from those minutes</h3>
        <Link
          to="/monitoring/logs"
          search={{ project: incident.projectId ?? undefined }}
          className={buttonLink}
        >
          Open in Logs
        </Link>
      </div>
      <div className="mt-4 overflow-hidden rounded-xl border border-term-line bg-terminal font-mono text-[12.5px] text-term-fg">
        <div className="flex items-center gap-2.5 border-b border-term-line bg-terminal-bar px-4 py-2.5">
          <span className="size-2 shrink-0 rounded-full bg-term-ok" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{app?.name}</span>
          <span className="text-term-dim tabular-nums">
            {plural(rows.length, "line")}
            {errors ? (
              <>
                , <span className="font-semibold text-term-error">{plural(errors, "error")}</span>
              </>
            ) : null}
          </span>
        </div>
        <div
          tabIndex={0}
          role="log"
          aria-label="Log from those minutes"
          aria-live="off"
          className="term-scroll max-h-[28rem] overflow-y-auto py-2.5 leading-[1.7]"
        >
          {rows.length === 0 ? (
            <p className="px-4 py-1 text-term-dim">
              Nothing was written then, or it was more than 7 days ago.
            </p>
          ) : null}
          {rows.map((row, i) => (
            <div key={i} data-kind={row.kind} className="term-row gap-x-3.5 px-4 py-0.5">
              <time
                dateTime={row.at}
                title={row.at}
                className="shrink-0 text-term-dim tabular-nums"
              >
                {TIME.format(new Date(row.at))}
              </time>
              <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">
                <LogText tokens={row.tokens} query={null} />
              </span>
            </div>
          ))}
        </div>
      </div>
      {cut ? (
        <p className="mt-3 text-[13px] text-muted-foreground">
          There is more than fits here, so you see the newest lines.
        </p>
      ) : null}
    </section>
  );
}

function Note({ id, note }: { id: string; note: string | null }) {
  const field = useId();
  const [text, setText] = useState(note ?? "");
  const [saved, setSaved] = useState(note ?? "");
  const save = useMutation({
    mutationFn: () =>
      api<{ note: string | null }>(`/api/monitoring/incidents/${id}/note`, {
        method: "PUT",
        body: { note: text },
      }),
    onSuccess: (result) => {
      setSaved(text);
      queryClient.setQueryData(incidentQuery(id).queryKey, (old: IncidentReport | undefined) =>
        old ? { ...old, note: result.note } : old,
      );
    },
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <Panel
        title="Note"
        footer={
          <Button type="submit" disabled={save.isPending || text === saved}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        }
      >
        <label htmlFor={field} className="sr-only">
          Note
        </label>
        <textarea
          id={field}
          rows={3}
          maxLength={2000}
          placeholder="What you learned, for next time"
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="w-full resize-y rounded-lg border border-input bg-field px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
        {save.error ? (
          <div className="mt-3">
            <Alert>{save.error.message}</Alert>
          </div>
        ) : null}
      </Panel>
    </form>
  );
}

/** The whole page as plain text, to keep or to send to someone. */
function reportText(report: IncidentReport): string {
  return [
    report.incident.title,
    whenText(report),
    "",
    "What happened",
    ...report.events.map(
      (e) => `${e.at}  ${e.title}${e.detail ? ` (${e.detail.replace(/\s+/g, " ")})` : ""}`,
    ),
    ...(report.note ? ["", "Note", report.note] : []),
    ...(report.lines.length
      ? ["", "Log", ...report.lines.map((line) => `${line.at}  ${line.text}`)]
      : []),
  ].join("\n");
}
