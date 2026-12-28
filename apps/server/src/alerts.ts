// Where alerts go, and which ones are worth a message. Rules and channels live in Postgres; the
// address or token of a channel is encrypted and never sent back to the browser.
import { eq } from "drizzle-orm";
import { alertChannels, alertRules, settings, type Database } from "@nocap/db";
import {
  quietHoursSchema,
  type AlertChannelInput,
  type AlertRuleKind,
  type QuietHours,
} from "@nocap/shared";
import type { Config } from "./config";
import { SecretBox, secretBox } from "./crypto";

export type SendAlert = (url: string, body: Record<string, unknown>) => Promise<void>;
export type AlertRule = typeof alertRules.$inferSelect;
type Channel = typeof alertChannels.$inferSelect;

interface Logger {
  error: (obj: unknown, msg?: string) => void;
}

export interface Message {
  text: string;
  event: string;
  state: "open" | "resolved" | "event";
}

export const postJson: SendAlert = async (url, body) => {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`The other side answered with HTTP ${response.status}`);
};

const QUIET_KEY = "alert_quiet_hours";
const NO_QUIET: QuietHours = { enabled: false, from: "22:00", to: "07:00", timeZone: "UTC" };
/** Worth waking someone up for. */
const URGENT: AlertRuleKind[] = ["down", "server_disk"];

/** What a channel keeps secret, and the part that is fine to show. */
export function channelSecret(input: AlertChannelInput): { secret: string; hint: string } {
  return input.type === "telegram"
    ? { secret: JSON.stringify([input.token, input.chat]), hint: input.chat }
    : { secret: input.url, hint: new URL(input.url).host };
}

/** "23:30" in someone's own time zone, to compare with the hours they picked. */
export function isQuiet(quiet: QuietHours, now: Date): boolean {
  if (!quiet.enabled || quiet.from === quiet.to) return false;
  const time = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: quiet.timeZone,
  }).format(now);
  return quiet.from < quiet.to
    ? time >= quiet.from && time < quiet.to
    : time >= quiet.from || time < quiet.to;
}

export class Alerts {
  constructor(
    private readonly db: Database,
    private readonly config: Config,
    private readonly log: Logger,
    private readonly send: SendAlert = postJson,
  ) {}

  rules(): Promise<AlertRule[]> {
    return this.db.select().from(alertRules).orderBy(alertRules.createdAt, alertRules.kind);
  }

  channels(): Promise<Channel[]> {
    return this.db.select().from(alertChannels).orderBy(alertChannels.createdAt);
  }

  async addChannel(input: AlertChannelInput): Promise<Channel> {
    const { secret, hint } = channelSecret(input);
    const [row] = await this.db
      .insert(alertChannels)
      .values({
        type: input.type,
        hint,
        secretEnc: secretBox(this.config.NOCAP_SECRET).seal(secret),
      })
      .returning();
    if (!row) throw new Error("Channel was not created");
    return row;
  }

  async quietHours(): Promise<QuietHours> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, QUIET_KEY));
    const saved = quietHoursSchema.safeParse(row?.value);
    return saved.success ? saved.data : NO_QUIET;
  }

  async setQuietHours(value: QuietHours): Promise<void> {
    await this.db
      .insert(settings)
      .values({ key: QUIET_KEY, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } });
  }

  /** Sends what these rules ask for, once per channel even when several rules match. */
  async notify(rules: AlertRule[], message: Message, now = new Date()): Promise<void> {
    const active = rules.filter((rule) => rule.enabled);
    if (active.length === 0) return;
    const urgent = active.some((rule) => URGENT.includes(rule.kind));
    if (!urgent && isQuiet(await this.quietHours(), now)) return;
    const everywhere = active.some((rule) => rule.channels === null);
    const wanted = new Set(active.flatMap((rule) => rule.channels ?? []));
    const channels = (await this.channels()).filter((c) => everywhere || wanted.has(c.id));
    await Promise.all(channels.map((channel) => this.deliver(channel, message)));
  }

  /** For messages that no rule can switch off, like a sign-in from a new browser. */
  async everywhere(message: Message): Promise<void> {
    await Promise.all((await this.channels()).map((channel) => this.deliver(channel, message)));
  }

  /** Returns false when the message did not arrive. Never throws. */
  async deliver(channel: Channel, { text, event, state }: Message): Promise<boolean> {
    const message = `Nocap Cloud: ${text}`;
    try {
      if (!this.config.NOCAP_SECRET) return false;
      const secret = new SecretBox(this.config.NOCAP_SECRET).open(channel.secretEnc);
      if (channel.type === "telegram") {
        const [token, chat] = JSON.parse(secret) as [string, string];
        await this.send(`https://api.telegram.org/bot${token}/sendMessage`, {
          chat_id: chat,
          text: message,
        });
      } else if (channel.type === "slack") {
        await this.send(secret, { text: message });
      } else if (channel.type === "discord") {
        await this.send(secret, { content: message.slice(0, 2000) });
      } else {
        // Slack and Discord addresses saved as a plain webhook keep working.
        await this.send(secret, { text: message, content: message, event, state });
      }
      return true;
    } catch (err) {
      // The address is a secret, and some errors repeat it: log only the kind of error.
      const reason = err instanceof Error ? err.name : "unknown";
      this.log.error({ channel: channel.id, type: channel.type, reason }, "alert was not sent");
      return false;
    }
  }
}
