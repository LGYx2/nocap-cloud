import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { ServiceLogLine } from "@nocap/shared";
import { LOG_RANGES, type LogRange } from "@nocap/shared/constants";
import { useEffect, useMemo, useRef, useState } from "react";
import { DownloadIcon } from "../components/icons";
import { MonitoringTabs } from "../components/monitoring-tabs";
import { ProjectFilter } from "../components/project-filter";
import { downloadLog, LogText, searchPattern } from "../components/terminal";
import { Alert, Button, buttonLink, cn, Field, FilterButton, selectClass } from "../components/ui";
import { plural } from "../lib/format";
import { highlightLine, type Line } from "../lib/highlight";
import { projectsQuery, serviceLogsQuery } from "../queries";
import { Page } from "./AppShell";

const RANGE_LABEL: Record<LogRange, string> = {
  "15m": "Last 15 minutes",
  "1h": "Last hour",
  "24h": "Last 24 hours",
  "7d": "Last 7 days",
};

const LEVELS = [
  ["all", "Every line"],
  ["warn", "Warnings"],
  ["error", "Errors"],
] as const;
type Level = (typeof LEVELS)[number][0];

/** Each service keeps its color, whatever is filtered out. */
const SERVICE_COLORS = ["text-term-info", "text-term-teal", "text-term-accent", "text-term-string"];

/** What every app and database wrote, in one list, for the server or for one project. */
export function MonitoringLogsPage() {
  const { project } = useSearch({ from: "/app/monitoring/logs" });
  const navigate = useNavigate({ from: "/monitoring/logs" });
  const { data: projects = [] } = useQuery(projectsQuery);
  const name = projects.find((p) => p.id === project)?.name;

  return (
    <Page
      crumbs={[{ label: "Monitoring" }]}
      title="Monitoring"
      description={`What every app and database${project ? ` in ${name ?? "this project"}` : ""} wrote, in one place. Kept for 7 days.`}
      actions={
        project ? null : (
          <ProjectFilter onPick={(id) => void navigate({ search: { project: id } })} />
        )
      }
    >
      <MonitoringTabs project={project} />
      <ServiceLogs key={project ?? "all"} project={project} />
    </Page>
  );
}

interface Shown extends ServiceLogLine {
  line: Line;
}

function ServiceLogs({ project }: { project?: string }) {
  const [range, setRange] = useState<LogRange>("15m");
  const [service, setService] = useState<string>();
  const [level, setLevel] = useState<Level>("all");
  const [search, setSearch] = useState("");
  // The lines on screen are filtered at once; the server looks through the rest a moment later.
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setAsked(search.trim()), 350);
    return () => clearTimeout(timer);
  }, [search]);
  const { data, error, isPlaceholderData } = useQuery(
    serviceLogsQuery({
      ...{ range, project, service },
      level: level === "all" ? undefined : level,
      search: asked || undefined,
    }),
  );
  const filtered = level !== "all" || search.trim() !== "";

  const services = useMemo(
    () =>
      new Map(
        data?.services.map((s, i) => [
          s.id,
          { name: s.name, color: SERVICE_COLORS[i % SERVICE_COLORS.length] },
        ]),
      ),
    [data?.services],
  );
  const lines = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (data?.lines ?? []).flatMap((entry): Shown[] => {
      if (service && entry.service !== service) return [];
      const line = highlightLine(entry.text);
      if (level !== "all" && line.kind !== level) return [];
      return entry.text.toLowerCase().includes(needle) ? [{ ...entry, line }] : [];
    });
  }, [data?.lines, service, level, search]);
  const query = useMemo(() => searchPattern(search), [search]);

  return (
    <section className="overflow-hidden rounded-2xl border bg-card">
      <div className="space-y-3.5 p-5">
        <div className="flex flex-wrap items-end gap-3">
          <Field
            label="Search"
            placeholder="orders, 404, timeout"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="min-w-0 flex-1 max-sm:basis-full"
            spellCheck={false}
            autoComplete="off"
          />
          <select
            aria-label="Time range"
            value={range}
            onChange={(e) => setRange(e.target.value as LogRange)}
            className={selectClass}
          >
            {LOG_RANGES.map((value) => (
              <option key={value} value={value}>
                {RANGE_LABEL[value]}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap justify-between gap-x-6 gap-y-2">
          {project && services.size > 1 ? (
            <div role="group" aria-label="Service" className="flex flex-wrap gap-2">
              <FilterButton
                active={!service}
                aria-pressed={!service}
                onClick={() => setService(undefined)}
              >
                All
              </FilterButton>
              {[...services].map(([id, { name }]) => (
                <FilterButton
                  key={id}
                  active={service === id}
                  aria-pressed={service === id}
                  onClick={() => setService(id)}
                >
                  {name}
                </FilterButton>
              ))}
            </div>
          ) : null}
          <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
            {LEVELS.map(([value, label]) => (
              <FilterButton
                key={value}
                active={level === value}
                aria-pressed={level === value}
                onClick={() => setLevel(value)}
              >
                {label}
              </FilterButton>
            ))}
          </div>
        </div>

        {error ? <Alert>{error.message}</Alert> : null}
        {data?.unread.length ? (
          <Alert>Could not read the log of {data.unread.join(", ")}. Is Docker running?</Alert>
        ) : null}

        <div className="overflow-hidden rounded-xl border border-term-line bg-terminal font-mono text-[12.5px] text-term-fg">
          <div className="flex items-center gap-2.5 border-b border-term-line bg-terminal-bar px-4 py-2.5">
            <span className="size-2 shrink-0 rounded-full bg-term-ok" aria-hidden="true" />
            <span className="flex-1">{RANGE_LABEL[range]}</span>
            <span className="text-term-dim tabular-nums">
              {data ? plural(lines.length, "line") : null}
            </span>
          </div>
          <Lines
            lines={lines}
            services={services}
            query={query}
            dated={range === "24h" || range === "7d"}
            busy={isPlaceholderData}
            empty={
              !data
                ? error
                  ? "No lines to show."
                  : "Reading the logs…"
                : filtered
                  ? "No lines match these filters."
                  : "Nothing was written in this time."
            }
          />
        </div>
        {data?.cut ? (
          <p className="text-[13px] text-muted-foreground">
            There is more than fits here, so you see the newest lines. Search, or pick a shorter
            time or {project ? "one service" : "a project"}, to see the rest.
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t bg-muted/40 px-5 py-3">
        {search.trim().length > 1 ? (
          <Link
            to="/monitoring/alerts"
            search={{ project, line: search.trim() }}
            className={buttonLink}
          >
            Alert me about lines like these
          </Link>
        ) : null}
        <Button
          type="button"
          variant="outline"
          disabled={lines.length === 0}
          onClick={() =>
            downloadLog(
              "nocap-logs",
              lines
                .map((l) => `${l.at} ${services.get(l.service)?.name ?? l.service} ${l.text}`)
                .join("\n"),
            )
          }
        >
          <DownloadIcon /> Download
        </Button>
      </div>
    </section>
  );
}

const TIME = new Intl.DateTimeFormat("en-GB", { timeStyle: "medium" });
const DAY = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short" });

function Lines({
  lines,
  services,
  query,
  dated,
  busy,
  empty,
}: {
  lines: Shown[];
  services: Map<string, { name: string; color?: string }>;
  query: RegExp | null;
  /** Shows the day too, for a range that can cross midnight. */
  dated: boolean;
  busy: boolean;
  empty: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  // Follows new lines, unless you scrolled up to read.
  useEffect(() => {
    if (box.current && stick.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines]);

  return (
    <div
      ref={box}
      onScroll={({ currentTarget: el }) => {
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
      tabIndex={0}
      role="log"
      aria-label="Logs of every service"
      aria-live="off"
      aria-busy={busy}
      className={cn(
        "term-scroll max-h-[34rem] min-h-40 overflow-y-auto py-2.5 leading-[1.7] transition-opacity",
        busy && "opacity-60",
      )}
    >
      {lines.length === 0 ? <p className="px-4 py-1 text-term-dim">{empty}</p> : null}
      {lines.map(({ at, service, line }, i) => {
        const time = new Date(at);
        const from = services.get(service);
        return (
          <div
            key={i}
            data-kind={line.kind}
            className="term-row flex-wrap gap-x-3.5 px-4 py-0.5 sm:flex-nowrap"
          >
            <time dateTime={at} title={at} className="shrink-0 text-term-dim tabular-nums">
              {dated ? `${DAY.format(time)} ` : ""}
              {TIME.format(time)}
            </time>
            <span title={from?.name} className={cn("truncate sm:w-32 sm:shrink-0", from?.color)}>
              {from?.name}
            </span>
            <span className="min-w-0 break-words whitespace-pre-wrap max-sm:basis-full sm:flex-1">
              <LogText tokens={line.tokens} query={query} />
            </span>
          </div>
        );
      })}
    </div>
  );
}
