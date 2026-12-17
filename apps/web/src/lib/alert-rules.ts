// The words for alert rules, shared by the list, the form and the tests.
import type { AlertChannelType, AlertRule, AlertRuleKind } from "@nocap/shared";

interface RuleWords {
  /** In the "When" list. */
  option: string;
  title: string;
  /** Rules about the whole server do not belong to an app or a project. */
  server?: boolean;
  /** Unit and starting value of the limit. */
  limit?: { unit: "%" | "MB" | "ms"; start: number };
  minutes?: boolean;
  text?: boolean;
}

export const RULES: Record<AlertRuleKind, RuleWords> = {
  down: { option: "Stops answering", title: "An app stops answering" },
  deploy_failed: { option: "Deployment fails", title: "A deployment fails" },
  app_memory: {
    option: "Memory of an app",
    title: "An app uses a lot of memory",
    limit: { unit: "MB", start: 512 },
    minutes: true,
  },
  app_cpu: {
    option: "CPU of an app",
    title: "An app uses a lot of CPU",
    limit: { unit: "%", start: 80 },
    minutes: true,
  },
  app_errors: {
    option: "Errors",
    title: "Too many errors",
    limit: { unit: "%", start: 5 },
    minutes: true,
  },
  app_slow: {
    option: "Slow answers",
    title: "Pages are slow",
    limit: { unit: "ms", start: 1000 },
    minutes: true,
  },
  log_line: { option: "A word in the log", title: "A word shows up in the log", text: true },
  server_disk: {
    option: "Server disk",
    title: "The disk is almost full",
    server: true,
    limit: { unit: "%", start: 85 },
  },
  server_memory: {
    option: "Server memory",
    title: "The memory is almost full",
    server: true,
    limit: { unit: "%", start: 90 },
  },
};

export const CHANNEL_NAME: Record<AlertChannelType, string> = {
  slack: "Slack",
  discord: "Discord",
  telegram: "Telegram",
  webhook: "Webhook",
};

type Names = Array<{ id: string; name: string }>;
const nameOf = (list: Names, id: string) => list.find((item) => item.id === id)?.name;

/** "Docs, above 512 MB for 5 minutes" */
export function ruleDetail(rule: AlertRule, apps: Names, projects: Names): string {
  const words = RULES[rule.kind];
  const where = words.server
    ? "This server"
    : rule.applicationId
      ? (nameOf(apps, rule.applicationId) ?? "An app")
      : rule.projectId
        ? `Any app in ${nameOf(projects, rule.projectId) ?? "a project"}`
        : "Any app";
  if (rule.kind === "down") return `${where}, 2 misses in a row`;
  if (words.text) return `${where}, “${rule.text}”`;
  if (!words.limit) return where;
  const unit = words.limit.unit === "%" ? "%" : ` ${words.limit.unit}`;
  const time = words.minutes
    ? ` for ${rule.minutes} ${rule.minutes === 1 ? "minute" : "minutes"}`
    : "";
  return `${where}, ${rule.kind === "app_slow" ? "slowest 5% " : ""}above ${rule.threshold}${unit}${time}`;
}

/** "Slack, Telegram" for the places a rule sends to. */
export function ruleChannels(
  rule: Pick<AlertRule, "channels">,
  channels: Array<{ id: string; type: AlertChannelType }>,
): string {
  const [first] = channels;
  if (!first) return "Nowhere yet";
  if (rule.channels === null) {
    return channels.length === 1 ? CHANNEL_NAME[first.type] : "Everywhere";
  }
  const names = channels
    .filter((channel) => rule.channels?.includes(channel.id))
    .map((channel) => CHANNEL_NAME[channel.type]);
  return [...new Set(names)].join(", ") || "Nowhere yet";
}
