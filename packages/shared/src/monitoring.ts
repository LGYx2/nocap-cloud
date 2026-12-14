import { z } from "zod";
import type { DatabaseEngine, StackId } from "./catalog";
import type { LogRange } from "./constants";

export const MONITOR_RANGES = ["1h", "24h", "7d"] as const;
export type MonitorRange = (typeof MONITOR_RANGES)[number];

export interface MetricPoint {
  /** Start of the time slot, in milliseconds since 1970. */
  t: number;
  /** Services: percent of one core. Server: load as a percent of all cores. */
  cpu: number;
  /** Bytes. */
  memory: number;
}

export interface MonitoredService {
  id: string;
  kind: "app" | "database";
  name: string;
  projectId: string;
  projectName: string;
  status: string;
  stack: StackId | null;
  engine: DatabaseEngine | null;
  /** Latest reading, or null when the service is not running. */
  cpu: number | null;
  memory: number | null;
  /** CPU over the range, oldest first, for a small chart. */
  spark: number[];
  /** Apps only: percent of checks that got an answer in the range. */
  uptime: number | null;
  /** Apps only: average answer time in the range. */
  responseMs: number | null;
}

export type IncidentKind =
  | "app_down"
  | "address_down"
  | "deploy_failed"
  | "server_memory"
  | "server_disk"
  | "app_memory"
  | "app_cpu"
  | "app_errors"
  | "app_slow"
  | "log_line";

export interface Incident {
  id: string;
  kind: IncidentKind;
  /** Application the incident is about, when there is one. */
  targetId: string | null;
  /** Null for the server, and for what was deleted since. */
  projectId: string | null;
  title: string;
  detail: string | null;
  startedAt: string;
  /** Null while it is still going on. */
  resolvedAt: string | null;
}

export interface MonitoringOverview {
  range: MonitorRange;
  server: { cpus: number; memoryTotal: number; points: MetricPoint[] };
  services: MonitoredService[];
  incidents: Incident[];
}

export interface UptimePoint {
  t: number;
  /** Share of checks in the slot that got an answer, 0 to 1. */
  up: number;
  ms: number | null;
}

export interface ServiceSeries {
  range: MonitorRange;
  points: MetricPoint[];
  checks: UptimePoint[];
  uptime: number | null;
  responseMs: number | null;
}

// ---------------------------------------------------------------- uptime

/** Days of history on the Uptime page. */
export const UPTIME_DAYS = 30;

export interface UptimeTarget {
  /** Share of checks that got an answer each day, 0 to 1. Null: no checks that day. */
  days: Array<{ day: string; up: number | null }>;
  uptime: number | null;
  responseMs: number | null;
}

export interface UptimeOverview {
  apps: Array<
    UptimeTarget & {
      id: string;
      name: string;
      projectId: string;
      projectName: string;
      stack: StackId | null;
      status: string;
      healthPath: string;
    }
  >;
  addresses: Array<
    UptimeTarget & { id: string; url: string; everyMinutes: number; projectId: string | null }
  >;
}

export interface CertificateStatus {
  hostname: string;
  applicationId: string;
  daysLeft: number | null;
  error: string | null;
}

export const addressCheckSchema = z.object({
  url: z
    .string()
    .trim()
    .max(500)
    .regex(/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?([/?]\S*)?$/i, {
      error: "Enter an address, like https://example.com",
    }),
  everyMinutes: z.union([z.literal(1), z.literal(5), z.literal(15), z.literal(60)]).default(1),
  projectId: z.uuid().nullish(),
});
export type AddressCheckInput = z.input<typeof addressCheckSchema>;

// ---------------------------------------------------------------- traffic

export interface TrafficReport {
  range: MonitorRange;
  /** Apps of the project, or all of them. */
  apps: Array<{ id: string; name: string; projectId: string }>;
  /** Every slot of the range. `requests` is for one minute, `errors` a percent. */
  points: Array<{ t: number; requests: number; slowest: number | null; errors: number }>;
  /** The same three numbers for the whole range. */
  requests: number;
  slowest: number | null;
  errors: number;
  /** In the last 24 hours, the slowest first. */
  addresses: Array<{
    path: string;
    app: string;
    requests: number;
    slowest: number | null;
    errors: number;
  }>;
  /** In the last 24 hours, the most visited first. */
  pages: Array<{ name: string; views: number }>;
  /** Sites that people came from. "" when they came straight here. */
  sources: Array<{ name: string; views: number }>;
}

// ---------------------------------------------------------------- alerts

export type AlertRuleKind =
  | "down"
  | "deploy_failed"
  | "server_disk"
  | "server_memory"
  | "app_memory"
  | "app_cpu"
  | "app_errors"
  | "app_slow"
  | "log_line";

export type AlertChannelType = "slack" | "discord" | "telegram" | "webhook";

export interface AlertChannel {
  id: string;
  type: AlertChannelType;
  /** The host or the chat. The full address or token is never sent back. */
  hint: string;
}

export interface AlertRule {
  id: string;
  kind: AlertRuleKind;
  projectId: string | null;
  applicationId: string | null;
  threshold: number | null;
  minutes: number | null;
  text: string | null;
  enabled: boolean;
  /** Null: all channels. */
  channels: string[] | null;
}

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: "Use a time like 22:00" });

/** Only urgent alerts are sent between these hours. */
export const quietHoursSchema = z.object({
  enabled: z.boolean(),
  from: time,
  to: time,
  timeZone: z
    .string()
    .max(60)
    .refine(
      (zone) => {
        try {
          return Boolean(new Intl.DateTimeFormat("en", { timeZone: zone }));
        } catch {
          return false;
        }
      },
      { error: "Unknown time zone" },
    ),
});
export type QuietHours = z.infer<typeof quietHoursSchema>;

export interface AlertSettings {
  rules: AlertRule[];
  channels: AlertChannel[];
  quiet: QuietHours;
}

const webhook = (pattern: RegExp, error: string) =>
  z.string().trim().max(500).regex(pattern, { error });

export const alertChannelSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("slack"),
    url: webhook(
      /^https:\/\/hooks\.slack\.com\/\S+$/,
      "Use the address Slack gives you, like https://hooks.slack.com/services/…",
    ),
  }),
  z.object({
    type: z.literal("discord"),
    url: webhook(
      /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\S+$/,
      "Use the address Discord gives you, like https://discord.com/api/webhooks/…",
    ),
  }),
  z.object({
    type: z.literal("webhook"),
    url: webhook(/^https:\/\/[a-z0-9.-]+(:\d+)?\/\S*$/i, "Use an https:// address"),
  }),
  z.object({
    type: z.literal("telegram"),
    token: webhook(/^\d+:[\w-]{20,}$/, "Use the token BotFather gives you"),
    chat: webhook(/^(-?\d+|@\w{4,})$/, "Use a chat number or a @channel"),
  }),
]);
export type AlertChannelInput = z.infer<typeof alertChannelSchema>;

const percent = (max: number) =>
  z
    .number({ error: "Enter a percent" })
    .min(1, { error: "At least 1%" })
    .max(max, { error: `At most ${max}%` });
const minutes = z.number().int().min(1).max(60);

/** What each kind of rule needs. */
const ruleFields = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("down") }),
  z.object({ kind: z.literal("deploy_failed") }),
  z.object({ kind: z.literal("server_disk"), threshold: percent(99) }),
  z.object({ kind: z.literal("server_memory"), threshold: percent(99) }),
  z.object({
    kind: z.literal("app_memory"),
    threshold: z.number({ error: "Enter a number of MB" }).min(1).max(4_000_000),
    minutes,
  }),
  z.object({ kind: z.literal("app_cpu"), threshold: percent(6400), minutes }),
  z.object({ kind: z.literal("app_errors"), threshold: percent(99), minutes }),
  z.object({
    kind: z.literal("app_slow"),
    threshold: z.number({ error: "Enter a number of ms" }).min(1).max(10_000, {
      error: "At most 10000 ms",
    }),
    minutes,
  }),
  z.object({
    kind: z.literal("log_line"),
    text: z.string().trim().min(2, { error: "Enter at least 2 characters" }).max(200),
  }),
]);

export const alertRuleSchema = z.intersection(
  ruleFields,
  z.object({
    projectId: z.uuid().nullish(),
    applicationId: z.uuid().nullish(),
    channels: z.array(z.uuid()).max(50).nullish(),
    enabled: z.boolean().default(true),
  }),
);
export type AlertRuleInput = z.input<typeof alertRuleSchema>;

export interface ServiceLogLine {
  /** When the service wrote it, as an ISO date. */
  at: string;
  /** Id of the app or database that wrote it. */
  service: string;
  text: string;
}

/** What several apps and databases wrote, in one list, oldest first. */
export interface ServiceLogs {
  range: LogRange;
  services: Array<Pick<MonitoredService, "id" | "kind" | "name" | "projectId">>;
  lines: ServiceLogLine[];
  /** True when there was more than fits, and only the newest lines are here. */
  cut: boolean;
  /** Names of services whose log could not be read. */
  unread: string[];
}

// ---------------------------------------------------------------- one incident

export interface IncidentEvent {
  at: string;
  tone: "bad" | "warn" | "good" | "plain";
  title: string;
  detail: string | null;
}

export interface IncidentReport {
  incident: Incident;
  note: string | null;
  app: { id: string; name: string; memoryMb: number | null } | null;
  /** Checks without an answer. Null when the incident is not about answers. */
  missed: number | null;
  /** A version that went live shortly before it started. */
  deployment: { id: string; at: string } | null;
  /** The app was close to its memory limit when it started. */
  memoryFull: boolean;
  events: IncidentEvent[];
  /** What the app wrote from a few minutes before until just after. */
  lines: ServiceLogLine[];
  cut: boolean;
}

export const incidentNoteSchema = z.object({ note: z.string().trim().max(2000) });
