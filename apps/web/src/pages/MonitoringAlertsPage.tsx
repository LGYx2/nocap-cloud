import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type {
  AlertChannel,
  AlertChannelInput,
  AlertChannelType,
  AlertRule,
  AlertRuleKind,
  AlertSettings,
  QuietHours,
} from "@nocap/shared";
import { type FormEvent, useState } from "react";
import { api, ApiRequestError } from "../api";
import { BrandIcon } from "../components/brand";
import { Dialog } from "../components/dialog";
import { CheckIcon, GlobeIcon, PlusIcon, TrashIcon } from "../components/icons";
import { MonitoringTabs } from "../components/monitoring-tabs";
import { Panel } from "../components/panel";
import { ProjectFilter } from "../components/project-filter";
import { Alert, Button, buttonLink, Field, Select } from "../components/ui";
import { CHANNEL_NAME, ruleChannels, ruleDetail, RULES } from "../lib/alert-rules";
import { alertSettingsQuery, allApplicationsQuery, projectsQuery, queryClient } from "../queries";
import { Page } from "./AppShell";

const refresh = () => queryClient.invalidateQueries({ queryKey: alertSettingsQuery.queryKey });

/** What is worth a message, and where it goes. */
export function MonitoringAlertsPage() {
  const { project, line } = useSearch({ from: "/app/monitoring/alerts" });
  const navigate = useNavigate({ from: "/monitoring/alerts" });
  const { data, error, isPending } = useQuery(alertSettingsQuery);
  const { data: projects = [] } = useQuery(projectsQuery);
  const { data: apps = [] } = useQuery(allApplicationsQuery);
  const [editing, setEditing] = useState<AlertRule>();
  const name = projects.find((p) => p.id === project)?.name ?? "this project";

  const own = data?.rules.filter((r) => !project || r.projectId === project) ?? [];
  const shared = project ? (data?.rules.filter((r) => !r.projectId && r.enabled) ?? []) : [];
  const words = (rule: AlertRule) => ruleDetail(rule, apps, projects);

  return (
    <Page
      crumbs={[{ label: "Monitoring" }]}
      title="Monitoring"
      description={`Choose what is worth a message${project ? ` in ${name}` : ""} and where it goes.`}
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
            <Panel title={project ? `Rules of ${name}` : "Rules"}>
              {own.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {project ? "No rules of its own yet." : "No rules yet. Nothing sends a message."}
                </p>
              ) : (
                <ul className="divide-y border-t">
                  {own.map((rule) => (
                    <RuleRow
                      key={rule.id}
                      rule={rule}
                      detail={words(rule)}
                      channels={data.channels}
                      onEdit={() => setEditing(rule)}
                    />
                  ))}
                </ul>
              )}
            </Panel>

            {shared.length > 0 ? (
              <section className="rounded-2xl border bg-card p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold">Rules for every project</h3>
                    <p className="mt-1 text-sm text-muted-foreground">They also watch {name}.</p>
                  </div>
                  <Link to="/monitoring/alerts" className={buttonLink}>
                    Change them
                  </Link>
                </div>
                <ul className="mt-4 divide-y border-t">
                  {shared.map((rule) => (
                    <li key={rule.id} className="flex items-center gap-3.5 py-3.5 last:pb-0">
                      <CheckIcon className="size-4 shrink-0 text-live" />
                      <RuleWords
                        rule={rule}
                        detail={words(rule)}
                        channels={ruleChannels(rule, data.channels)}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <Panel title="New rule">
              <RuleForm
                // Empty again after a rule is added, and each project has its own apps.
                key={`${project}-${line}-${data.rules.length}`}
                project={project}
                line={line}
                channels={data.channels}
                apps={apps}
                projects={projects}
              />
            </Panel>
          </div>

          <div className="min-w-0 space-y-5">
            <Channels channels={data.channels} />
            <Quiet quiet={data.quiet} />
          </div>
        </div>
      )}
      <Dialog
        open={Boolean(editing)}
        onClose={() => setEditing(undefined)}
        title="Edit rule"
        size="lg"
      >
        {editing && data ? (
          <div className="mt-5">
            <RuleForm
              key={editing.id}
              rule={editing}
              project={project}
              channels={data.channels}
              apps={apps}
              projects={projects}
              onDone={() => setEditing(undefined)}
            />
          </div>
        ) : null}
      </Dialog>
    </Page>
  );
}

// ---------------------------------------------------------------- rules

function RuleWords({
  rule,
  detail,
  channels,
}: {
  rule: AlertRule;
  detail: string;
  channels: string;
}) {
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
      <span className="min-w-0 flex-1 basis-48">
        <span className="block text-sm font-medium text-foreground">{RULES[rule.kind].title}</span>
        <span className="mt-0.5 block break-words">{detail}</span>
      </span>
      <span className="sm:w-28">{channels}</span>
    </span>
  );
}

function RuleRow({
  rule,
  detail,
  channels,
  onEdit,
}: {
  rule: AlertRule;
  detail: string;
  channels: AlertChannel[];
  onEdit: () => void;
}) {
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => {
      const { id, threshold, minutes, text, ...rest } = rule;
      return api(`/api/monitoring/rules/${id}`, {
        method: "PUT",
        body: {
          ...rest,
          threshold: threshold ?? undefined,
          minutes: minutes ?? undefined,
          text: text ?? undefined,
          enabled,
        },
      });
    },
    onSuccess: refresh,
  });
  return (
    <li className="flex items-center gap-3.5 py-3.5 last:pb-0">
      <input
        type="checkbox"
        aria-label={`${RULES[rule.kind].title}: ${detail}`}
        checked={toggle.isPending ? toggle.variables : rule.enabled}
        disabled={toggle.isPending}
        onChange={(e) => toggle.mutate(e.target.checked)}
        className="size-4 shrink-0 accent-primary"
      />
      <RuleWords rule={rule} detail={detail} channels={ruleChannels(rule, channels)} />
      <Button variant="outline" onClick={onEdit}>
        Edit
      </Button>
    </li>
  );
}

const ALL = "all";

function RuleForm({
  rule,
  project,
  line,
  channels,
  apps,
  projects,
  onDone,
}: {
  /** The rule to change. A new one without it. */
  rule?: AlertRule;
  project?: string;
  /** Text from the Logs page, for a rule about lines like it. */
  line?: string;
  channels: AlertChannel[];
  apps: Array<{ id: string; name: string; projectId: string }>;
  projects: Array<{ id: string; name: string }>;
  onDone?: () => void;
}) {
  const [kind, setKind] = useState<AlertRuleKind>(rule?.kind ?? (line ? "log_line" : "app_memory"));
  const words = RULES[kind];
  const [target, setTarget] = useState(
    rule?.applicationId
      ? `app:${rule.applicationId}`
      : rule?.projectId
        ? `project:${rule.projectId}`
        : project
          ? `project:${project}`
          : ALL,
  );
  const [limit, setLimit] = useState(String(rule?.threshold ?? words.limit?.start ?? ""));
  const [minutes, setMinutes] = useState(rule?.minutes ?? 5);
  const [text, setText] = useState(rule?.text ?? line ?? "");
  const saved = rule?.channels;
  const [place, setPlace] = useState(saved ? saved.join() : ALL);

  const done = async () => {
    await refresh();
    onDone?.();
  };
  const save = useMutation({
    mutationFn: () => {
      const [type, id] = target.split(":");
      return api(rule ? `/api/monitoring/rules/${rule.id}` : "/api/monitoring/rules", {
        method: rule ? "PUT" : "POST",
        body: {
          kind,
          projectId: type === "project" ? id : null,
          applicationId: type === "app" ? id : null,
          threshold: words.limit ? Number(limit.replace(",", ".")) : undefined,
          minutes: words.minutes ? minutes : undefined,
          text: words.text ? text : undefined,
          channels: place === ALL ? null : place.split(","),
          enabled: rule?.enabled ?? true,
        },
      });
    },
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/api/monitoring/rules/${rule?.id}`, { method: "DELETE" }),
    onSuccess: done,
  });
  const fields = save.error instanceof ApiRequestError ? save.error.fields : {};
  const other = save.error && Object.keys(fields).length === 0 ? save.error : remove.error;
  const choices = project ? apps.filter((app) => app.projectId === project) : apps;

  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <div className="flex flex-wrap items-start gap-4">
        <Select
          label="When"
          value={kind}
          onChange={(e) => {
            const next = e.target.value as AlertRuleKind;
            setKind(next);
            setLimit(String(RULES[next].limit?.start ?? ""));
          }}
          className="flex-[1_1_160px]"
        >
          {(Object.keys(RULES) as AlertRuleKind[])
            .filter((key) => !project || !RULES[key].server)
            .map((key) => (
              <option key={key} value={key}>
                {RULES[key].option}
              </option>
            ))}
        </Select>
        <Select
          label="Of"
          value={words.server ? "server" : target}
          disabled={words.server}
          onChange={(e) => setTarget(e.target.value)}
          className="flex-[1_1_130px]"
        >
          {words.server ? <option value="server">This server</option> : null}
          {project ? null : <option value={ALL}>Any app</option>}
          {projects
            .filter((p) => !project || p.id === project)
            .map((p) => (
              <option key={p.id} value={`project:${p.id}`}>
                {project ? "Any app" : `Any app in ${p.name}`}
              </option>
            ))}
          {choices.map((app) => (
            <option key={app.id} value={`app:${app.id}`}>
              {app.name}
            </option>
          ))}
        </Select>
        {words.limit ? (
          <Field
            label={`Is above (${words.limit.unit})`}
            inputMode="decimal"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            error={fields.threshold}
            className="flex-[1_1_100px]"
          />
        ) : null}
        {words.minutes ? (
          <Select
            label="For"
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value))}
            className="flex-[1_1_110px]"
          >
            {[...new Set([1, 5, 10, 15, 30, 60, minutes])]
              .sort((a, b) => a - b)
              .map((value) => (
                <option key={value} value={value}>
                  {value === 1 ? "1 minute" : `${value} minutes`}
                </option>
              ))}
          </Select>
        ) : null}
        {words.text ? (
          <Field
            label="Has this text"
            placeholder="payment failed"
            value={text}
            onChange={(e) => setText(e.target.value)}
            error={fields.text}
            maxLength={200}
            className="flex-[2_1_200px]"
            spellCheck={false}
            autoComplete="off"
          />
        ) : null}
        <Select
          label="Send to"
          value={place}
          onChange={(e) => setPlace(e.target.value)}
          className="flex-[1_1_130px]"
        >
          <option value={ALL}>Everywhere</option>
          {saved && saved.length > 1 ? (
            <option value={saved.join()}>{ruleChannels({ channels: saved }, channels)}</option>
          ) : null}
          {channels.map((channel) => (
            <option key={channel.id} value={channel.id}>
              {CHANNEL_NAME[channel.type]}, {channel.hint}
            </option>
          ))}
        </Select>
      </div>
      {other ? (
        <div className="mt-4">
          <Alert>{other.message}</Alert>
        </div>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        {rule ? (
          <Button
            type="button"
            variant="ghost"
            className="mr-auto text-destructive"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            <TrashIcon />
            Delete rule
          </Button>
        ) : null}
        <Button type="submit" disabled={save.isPending}>
          {rule ? null : <PlusIcon />}
          {save.isPending ? "Saving…" : rule ? "Save" : "Add rule"}
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- where alerts go

function ChannelMark({ type, className }: { type: AlertChannelType; className: string }) {
  if (type === "webhook") return <GlobeIcon className={className} />;
  // Slack's mark has four colors, so it is a picture and not a shape in one color.
  if (type === "slack") return <img src="/brands/slack.svg" alt="" className={className} />;
  return <BrandIcon name={type} className={className} />;
}

function Channels({ channels }: { channels: AlertChannel[] }) {
  const [adding, setAdding] = useState<AlertChannelType>();
  return (
    <Panel
      title="Where alerts go"
      description={
        channels.length ? undefined : "Nowhere yet. Add a place to get a message when it matters."
      }
    >
      {channels.length ? (
        <>
          <ul className="mb-5 divide-y border-t">
            {channels.map((channel) => (
              <ChannelRow key={channel.id} channel={channel} />
            ))}
          </ul>
          <p className="mb-2.5 text-sm font-medium">Add another place</p>
        </>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {(Object.keys(CHANNEL_NAME) as AlertChannelType[]).map((type) => (
          <Button key={type} variant="outline" onClick={() => setAdding(type)}>
            <ChannelMark type={type} className="size-4 shrink-0" />
            {CHANNEL_NAME[type]}
          </Button>
        ))}
      </div>
      <Dialog
        open={Boolean(adding)}
        onClose={() => setAdding(undefined)}
        title={
          adding
            ? `Send alerts to ${adding === "webhook" ? "a webhook" : CHANNEL_NAME[adding]}`
            : ""
        }
        description={adding ? HELP[adding] : undefined}
      >
        {adding ? (
          <ChannelForm key={adding} type={adding} onDone={() => setAdding(undefined)} />
        ) : null}
      </Dialog>
    </Panel>
  );
}

function ChannelRow({ channel }: { channel: AlertChannel }) {
  const [tested, setTested] = useState(false);
  const test = useMutation({
    mutationFn: () => api(`/api/monitoring/channels/${channel.id}/test`, { method: "POST" }),
    onSuccess: () => {
      setTested(true);
      setTimeout(() => setTested(false), 2500);
    },
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/api/monitoring/channels/${channel.id}`, { method: "DELETE" }),
    onSuccess: refresh,
  });
  const error = test.error ?? remove.error;
  const name = CHANNEL_NAME[channel.type];
  return (
    <li className="flex items-center gap-3.5 py-3.5">
      <ChannelMark type={channel.type} className="size-5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{name}</p>
        <p className="mt-0.5 truncate text-[13px] text-muted-foreground" title={channel.hint}>
          {channel.hint}
        </p>
        <div className="mt-2 flex flex-wrap gap-1">
          <Button variant="outline" disabled={test.isPending} onClick={() => test.mutate()}>
            {tested ? <CheckIcon /> : null}
            {tested ? "Sent" : "Send a test"}
          </Button>
          <Button
            variant="ghost"
            className="px-2.5 text-muted-foreground hover:text-destructive"
            aria-label={`Remove ${name}, ${channel.hint}`}
            title="Remove"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            <TrashIcon />
          </Button>
        </div>
        {error ? <p className="mt-2 text-[13px] text-destructive">{error.message}</p> : null}
      </div>
    </li>
  );
}

const HELP: Record<AlertChannelType, string> = {
  slack:
    "In Slack, open Apps, add Incoming Webhooks, pick a channel and copy the address it gives you.",
  discord:
    "In Discord, open the settings of the channel, then Integrations, Webhooks, and copy the address.",
  telegram:
    "Create a bot with @BotFather, add it to the chat, and paste its token and the number of the chat.",
  webhook: "Nocap sends a JSON POST with text, event and state to this address.",
};

const PLACEHOLDER = {
  slack: "https://hooks.slack.com/services/…",
  discord: "https://discord.com/api/webhooks/…",
  webhook: "https://example.com/alerts",
};

function ChannelForm({ type, onDone }: { type: AlertChannelType; onDone: () => void }) {
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [chat, setChat] = useState("");
  const add = useMutation({
    mutationFn: () => {
      const body: AlertChannelInput =
        type === "telegram"
          ? { type, token: token.trim(), chat: chat.trim() }
          : { type, url: url.trim() };
      return api("/api/monitoring/channels", { method: "POST", body });
    },
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  const fields = add.error instanceof ApiRequestError ? add.error.fields : {};
  const ready = type === "telegram" ? token.trim() && chat.trim() : url.trim();
  return (
    <form
      className="mt-5 space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        add.mutate();
      }}
    >
      {type === "telegram" ? (
        <>
          <Field
            label="Token of the bot"
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            error={fields.token}
            hint="It is stored encrypted and never shown again."
            autoComplete="off"
          />
          <Field
            label="Chat"
            placeholder="-1001234567890"
            value={chat}
            onChange={(e) => setChat(e.target.value)}
            error={fields.chat}
            autoComplete="off"
          />
        </>
      ) : (
        <Field
          label="Webhook address"
          placeholder={PLACEHOLDER[type]}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          error={fields.url}
          hint="It is stored encrypted and never shown again."
          spellCheck={false}
          autoComplete="off"
        />
      )}
      {add.error && Object.keys(fields).length === 0 ? <Alert>{add.error.message}</Alert> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={add.isPending || !ready}>
          {add.isPending ? "Saving…" : "Add"}
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- quiet hours

const timeClass =
  "mx-1 h-8 rounded-lg border border-input bg-field px-2 text-[13px] text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

function Quiet({ quiet }: { quiet: QuietHours }) {
  const [hours, setHours] = useState(quiet);
  const save = useMutation({
    mutationFn: (value: QuietHours) =>
      api<{ quiet: QuietHours }>("/api/monitoring/quiet", { method: "PUT", body: value }),
    onSuccess: ({ quiet: saved }) =>
      queryClient.setQueryData(alertSettingsQuery.queryKey, (old: AlertSettings | undefined) =>
        old ? { ...old, quiet: saved } : old,
      ),
  });
  function change(part: Partial<QuietHours>) {
    // The hours are those of the person who sets them, not of the server.
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    const value = { ...hours, ...part, timeZone };
    setHours(value);
    if (value.from && value.to) save.mutate(value);
  }
  return (
    <Panel title="Quiet hours">
      <label className="flex items-start gap-2.5 text-sm">
        <input
          type="checkbox"
          checked={hours.enabled}
          onChange={(e) => change({ enabled: e.target.checked })}
          className="mt-0.5 size-4 shrink-0 accent-primary"
        />
        <span>
          <span className="font-medium">Only urgent alerts at night</span>
          <span className="mt-0.5 block text-muted-foreground">
            From {hours.from} to {hours.to}, only when an app stops or the disk is full.
          </span>
        </span>
      </label>
      {hours.enabled ? (
        <p className="mt-3 text-sm whitespace-nowrap text-muted-foreground">
          <input
            type="time"
            aria-label="From"
            value={hours.from}
            onChange={(e) => change({ from: e.target.value })}
            className={timeClass}
          />
          to
          <input
            type="time"
            aria-label="To"
            value={hours.to}
            onChange={(e) => change({ to: e.target.value })}
            className={timeClass}
          />
        </p>
      ) : null}
      {save.error ? (
        <div className="mt-3">
          <Alert>{save.error.message}</Alert>
        </div>
      ) : null}
    </Panel>
  );
}
