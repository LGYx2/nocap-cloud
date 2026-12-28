import type { AlertRule } from "@nocap/shared";
import { describe, expect, it } from "vitest";
import { ruleChannels, ruleDetail } from "./alert-rules";

const rule = (changes: Partial<AlertRule>): AlertRule => ({
  id: "r1",
  kind: "down",
  projectId: null,
  applicationId: null,
  threshold: null,
  minutes: null,
  text: null,
  enabled: true,
  channels: null,
  ...changes,
});
const detail = (changes: Partial<AlertRule>) =>
  ruleDetail(rule(changes), [{ id: "a1", name: "Docs" }], [{ id: "p1", name: "Shop" }]);

describe("alert rules in words", () => {
  it("says what is watched and when it is too much", () => {
    expect(detail({})).toBe("Any app, 2 misses in a row");
    expect(detail({ kind: "deploy_failed", projectId: "p1" })).toBe("Any app in Shop");
    expect(detail({ kind: "server_disk", threshold: 85 })).toBe("This server, above 85%");
    expect(detail({ kind: "app_memory", applicationId: "a1", threshold: 512, minutes: 1 })).toBe(
      "Docs, above 512 MB for 1 minute",
    );
    expect(detail({ kind: "app_errors", threshold: 5, minutes: 5 })).toBe(
      "Any app, above 5% for 5 minutes",
    );
    expect(detail({ kind: "app_slow", threshold: 1000, minutes: 10 })).toBe(
      "Any app, slowest 5% above 1000 ms for 10 minutes",
    );
    expect(detail({ kind: "log_line", text: "payment failed" })).toBe("Any app, “payment failed”");
  });

  it("says where it goes", () => {
    const channels = [
      { id: "c1", type: "slack" as const },
      { id: "c2", type: "telegram" as const },
    ];
    expect(ruleChannels({ channels: null }, [])).toBe("Nowhere yet");
    expect(ruleChannels({ channels: null }, channels.slice(0, 1))).toBe("Slack");
    expect(ruleChannels({ channels: null }, channels)).toBe("Everywhere");
    expect(ruleChannels({ channels: ["c2"] }, channels)).toBe("Telegram");
  });
});
