// The Uptime and Alerts pages of the demo. Part of the demo's fake API, see demo.ts.
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import {
  addressCheckSchema,
  alertChannelSchema,
  alertRuleSchema,
  quietHoursSchema,
  type AlertChannel,
  type AlertRule,
  type AlertSettings,
  type CertificateStatus,
  type Incident,
  type IncidentReport,
  type ServiceLogLine,
  type UptimeOverview,
  type UptimeTarget,
} from "@nocap/shared";
import type { DemoState } from "./demo";

const DAY = 86_400_000;
const DAYS = 30;

export interface DemoWatch {
  rules: AlertRule[];
  channels: AlertChannel[];
  quiet: AlertSettings["quiet"];
  /** What was written about incidents. */
  notes: Record<string, string | null>;
  addresses: Array<{
    id: string;
    url: string;
    everyMinutes: number;
    projectId: string | null;
    createdAt: number;
  }>;
}

type Reply = { status: number; data: unknown };
type Schema<T> = {
  safeParse: (value: unknown) => {
    success: boolean;
    data?: T;
    error?: { issues: Array<{ path: PropertyKey[]; message: string }> };
  };
};

// A copy, like a real answer: the page must not see later changes to the same objects.
const ok = (data: unknown, status = 200): Reply => ({ status, data: structuredClone(data) });
const fail = (status: number, error: string, fields?: Record<string, string>): Reply => ({
  status,
  data: { error, fields },
});

function parse<T>(schema: Schema<T>, body: unknown): { input: T } | { reply: Reply } {
  const result = schema.safeParse(body);
  if (result.success && result.data !== undefined) return { input: result.data };
  const fields: Record<string, string> = {};
  for (const { path, message } of result.error?.issues ?? []) fields[path.join(".")] ??= message;
  return { reply: fail(400, "Check the highlighted fields", fields) };
}

const CHANNEL = "c4000000-0000-4000-8000-000000000001";

export function seedWatch(apps: DemoState["apps"], now: number): DemoWatch {
  const ingest = apps.find((a) => a.name === "Ingest");
  const rule = (n: number, part: Partial<AlertRule> & Pick<AlertRule, "kind">): AlertRule => ({
    id: `c5000000-0000-4000-8000-00000000000${n}`,
    projectId: null,
    applicationId: null,
    threshold: null,
    minutes: null,
    text: null,
    enabled: true,
    channels: null,
    ...part,
  });
  return {
    channels: [{ id: CHANNEL, type: "slack", hint: "hooks.slack.com" }],
    notes: {},
    quiet: { enabled: false, from: "22:00", to: "07:00", timeZone: "UTC" },
    rules: [
      rule(1, { kind: "down" }),
      rule(2, { kind: "deploy_failed" }),
      rule(3, { kind: "server_disk", threshold: 90 }),
      rule(4, { kind: "server_memory", threshold: 92 }),
      ...(ingest
        ? [
            rule(5, {
              kind: "app_memory",
              projectId: ingest.projectId,
              applicationId: ingest.id,
              threshold: 512,
              minutes: 5,
            }),
            rule(6, {
              kind: "log_line",
              projectId: ingest.projectId,
              text: "timeout",
              enabled: false,
            }),
          ]
        : []),
    ],
    addresses: [
      {
        id: "c6000000-0000-4000-8000-000000000001",
        url: "https://status.partner.example/api",
        everyMinutes: 5,
        projectId: ingest?.projectId ?? null,
        createdAt: now - 12 * DAY,
      },
    ],
  };
}

/** Days since `since`, with the misses given as days ago. */
function history(
  since: number,
  now: number,
  responseMs: number | null,
  misses: Record<number, number> = {},
): UptimeTarget {
  const days = Array.from({ length: DAYS }, (_, i) => {
    const ago = DAYS - 1 - i;
    const at = now - ago * DAY;
    const started = responseMs != null && at >= since - DAY;
    return {
      day: new Date(at).toISOString().slice(0, 10),
      up: started ? 1 - (misses[ago] ?? 0) : null,
    };
  });
  const known = days.flatMap((d) => (d.up == null ? [] : [d.up]));
  const average = known.reduce((sum, up) => sum + up, 0) / known.length;
  return { days, uptime: known.length ? Math.floor(average * 10_000) / 100 : null, responseMs };
}

const MINUTE = 60_000;

export function incidentReport(
  state: DemoState,
  incident: Incident,
  logs: ServiceLogLine[],
): IncidentReport {
  const app = state.apps.find((a) => a.id === incident.targetId);
  const start = Date.parse(incident.startedAt);
  const end = Date.parse(incident.resolvedAt ?? incident.startedAt);
  const at = (ms: number) => new Date(ms).toISOString();
  const down = incident.kind === "app_down";
  const from = at(start - 5 * MINUTE);
  const to = at(end + 2 * MINUTE);
  const story: ServiceLogLine[] = down
    ? [
        [-95_000, "WARN queue is growing: 4200 events waiting"],
        [-71_000, "ERROR could not reach redis: timeout after 5000 ms"],
        [-70_000, "Error: worker stopped, no connection to the queue"],
        [end - start - 20_000, "INFO connected to redis"],
        [end - start - 2_000, "GET / 200 8ms"],
      ].map(([ms, text]) => ({
        at: at(start + Number(ms)),
        service: incident.targetId ?? "",
        text: String(text),
      }))
    : [];
  return {
    incident,
    note: state.watch.notes[incident.id] ?? null,
    app: app ? { id: app.id, name: app.name, memoryMb: app.memoryMb } : null,
    missed: down ? Math.round((end - start) / MINUTE) + 1 : null,
    deployment: null,
    memoryFull: false,
    events: down
      ? [
          {
            at: at(start - MINUTE),
            tone: "bad",
            title: "No answer",
            detail: `The first miss, on port ${app?.port ?? 3000}`,
          },
          { at: at(start), tone: "bad", title: "Incident opened", detail: "Second miss in a row" },
          {
            at: at(end - 30_000),
            tone: "plain",
            title: `${app?.name ?? "The app"} was restarted`,
            detail: "By hand, in the panel",
          },
          { at: at(end), tone: "good", title: "It answered again", detail: "Incident closed" },
        ]
      : [{ at: at(start), tone: "bad", title: incident.title, detail: incident.detail }],
    lines: [
      ...logs.filter(
        (l) =>
          l.service === incident.targetId &&
          l.at >= from &&
          l.at <= to &&
          // Nothing but the story while it was down.
          (!down || l.at < at(start - 100_000) || l.at > at(end)),
      ),
      ...story,
    ].sort((a, b) => a.at.localeCompare(b.at)),
    cut: false,
  };
}

/** Answers the routes of this file, or null when the route is another one. */
export function watchRoutes(
  state: DemoState,
  route: string,
  query: URLSearchParams,
  body: unknown,
  now: number,
  newId: () => string,
): Reply | null {
  const { watch } = state;
  const project = query.get("project");
  const projectOf = (appId: string) => state.apps.find((a) => a.id === appId)?.projectId;
  const id = route.split("/")[4] ?? "";

  if (route === "GET /api/monitoring/uptime") {
    return ok({
      apps: [...state.apps]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .filter((a) => !project || a.projectId === project)
        .map((a, i) => ({
          id: a.id,
          name: a.name,
          projectId: a.projectId,
          projectName: state.projects.find((p) => p.id === a.projectId)?.name ?? "",
          stack: a.stack,
          status: a.status,
          healthPath: a.healthPath,
          ...history(
            // The sample apps are some days old. Show a full month for them, not for new ones.
            Date.parse(a.createdAt) - (now - Date.parse(a.createdAt) > 3_600_000 ? DAYS * DAY : 0),
            now,
            a.status === "running" ? 8 + ((a.name.length * 7 + i * 11) % 60) : null,
            a.name === "Ingest" ? { 0: 0.0031 } : {},
          ),
        })),
      addresses: watch.addresses
        .filter((c) => !project || c.projectId === project)
        .map(({ createdAt, ...check }) => ({
          ...check,
          ...history(createdAt, now, 184, createdAt < now - 5 * DAY ? { 4: 0.02 } : {}),
        })),
    } satisfies UptimeOverview);
  }
  if (route === "POST /api/monitoring/addresses") {
    const parsed = parse(addressCheckSchema, body);
    if ("reply" in parsed) return parsed.reply;
    const { url, everyMinutes, projectId = null } = parsed.input;
    const check = { id: newId(), url, everyMinutes, projectId, createdAt: now };
    watch.addresses.push(check);
    return ok({ id: check.id }, 201);
  }
  if (route.startsWith("DELETE /api/monitoring/addresses/")) {
    watch.addresses = watch.addresses.filter((c) => c.id !== id);
    return ok(null, 204);
  }
  if (route === "GET /api/monitoring/certificates") {
    const certificates = state.domains
      .filter((d) => d.https && (!project || projectOf(d.applicationId) === project))
      .map((d, i): CertificateStatus => {
        const fresh = now - Date.parse(d.createdAt) < 60_000;
        return {
          hostname: d.hostname,
          applicationId: d.applicationId,
          daysLeft: fresh ? null : 83 - ((i * 19) % 48),
          error: fresh ? "No valid certificate yet" : null,
        };
      });
    return ok({ certificates });
  }

  if (route === "GET /api/monitoring/alerts") {
    return ok({
      rules: watch.rules,
      channels: watch.channels,
      quiet: watch.quiet,
    } satisfies AlertSettings);
  }
  const ruleRoute = /^(POST|PUT|DELETE) \/api\/monitoring\/rules/.exec(route);
  if (ruleRoute?.[1] === "DELETE") {
    watch.rules = watch.rules.filter((r) => r.id !== id);
    return ok(null, 204);
  }
  if (ruleRoute) {
    const parsed = parse(alertRuleSchema, body);
    if ("reply" in parsed) return parsed.reply;
    const { input } = parsed;
    const server = input.kind === "server_disk" || input.kind === "server_memory";
    const applicationId = server ? null : (input.applicationId ?? null);
    const rule: AlertRule = {
      id: ruleRoute[1] === "PUT" ? id : newId(),
      kind: input.kind,
      applicationId,
      projectId: applicationId
        ? (projectOf(applicationId) ?? null)
        : server
          ? null
          : (input.projectId ?? null),
      threshold: "threshold" in input ? input.threshold : null,
      minutes: "minutes" in input ? input.minutes : null,
      text: "text" in input ? input.text : null,
      channels: input.channels ?? null,
      enabled: input.enabled,
    };
    if (ruleRoute[1] === "POST") watch.rules.push(rule);
    else watch.rules = watch.rules.map((r) => (r.id === id ? rule : r));
    return ok({ rule }, ruleRoute[1] === "POST" ? 201 : 200);
  }

  if (route === "POST /api/monitoring/channels") {
    const parsed = parse(alertChannelSchema, body);
    if ("reply" in parsed) return parsed.reply;
    const { input } = parsed;
    const channel: AlertChannel = {
      id: newId(),
      type: input.type,
      hint: input.type === "telegram" ? input.chat : new URL(input.url).host,
    };
    watch.channels.push(channel);
    return ok({ channel }, 201);
  }
  if (/^POST \/api\/monitoring\/channels\/[^/]+\/test$/.test(route)) {
    // The demo never calls out: it only pretends the message went through.
    return ok({ sent: true });
  }
  if (route.startsWith("DELETE /api/monitoring/channels/")) {
    watch.channels = watch.channels.filter((c) => c.id !== id);
    for (const rule of watch.rules) {
      const left = rule.channels?.filter((c) => c !== id);
      if (left) rule.channels = left.length ? left : null;
    }
    return ok(null, 204);
  }
  if (route === "PUT /api/monitoring/quiet") {
    const parsed = parse(quietHoursSchema, body);
    if ("reply" in parsed) return parsed.reply;
    watch.quiet = parsed.input;
    return ok({ quiet: watch.quiet });
  }
  return null;
}
