import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { findUpdate, UpdateCheck } from "../src/updates";

const release = (tag: string, body = "", extra: object = {}) => ({
  tag_name: tag,
  html_url: "https://evil.example.com",
  body,
  draft: false,
  prerelease: false,
  ...extra,
});

describe("update notice", () => {
  it("finds the newest version by number, not by order", () => {
    const releases = [release("v0.2.0"), release("v0.10.0"), release("v0.9.1")];
    expect(findUpdate("v0.2.0", releases)).toEqual({
      version: "v0.10.0",
      security: false,
      url: "https://github.com/LGYx2/nocap-cloud/releases/tag/v0.10.0",
    });
    expect(findUpdate("v0.10.0", releases)).toBeNull();
  });

  it("marks security fixes, also in a version that was skipped", () => {
    const releases = [
      release("v0.4.0", "### Added\n\n- Charts"),
      release("v0.3.0", "### Security\n\n- A fix"),
      release("v0.2.0", "### Security\n\n- An old fix"),
    ];
    expect(findUpdate("v0.2.0", releases)?.security).toBe(true);
    expect(findUpdate("v0.3.0", releases)?.security).toBe(false);
  });

  it("leaves out drafts, test versions and anything that is not a version", () => {
    const releases = [
      release("v0.3.0", "", { draft: true }),
      release("v0.3.0-rc.1", "", { prerelease: true }),
      release("v9.9.9-beta"),
      release("nightly"),
    ];
    expect(findUpdate("v0.2.0", releases)).toBeNull();
    expect(findUpdate("dev", [release("v1.0.0")])).toBeNull();
    expect(findUpdate("v0.3.0-rc.1", [release("v0.3.0")])?.version).toBe("v0.3.0");
  });

  it("asks GitHub once a day, again after an hour when it failed, and never when turned off", async () => {
    let calls = 0;
    let up = false;
    const http = (async () => {
      calls += 1;
      return up ? Response.json([release("v0.2.0")]) : new Response("", { status: 500 });
    }) as typeof fetch;
    const config = (extra: object = {}) =>
      loadConfig({ DATABASE_URL: "x", NOCAP_VERSION: "v0.1.0", ...extra });
    const check = new UpdateCheck(config(), http);
    const hour = 60 * 60 * 1000;
    const at = async (hours: number) => {
      check.get(1e12 + hours * hour);
      await check.idle();
    };

    await at(0);
    await at(0.5);
    expect(calls).toBe(1);
    up = true;
    await at(1);
    await at(20);
    expect(calls).toBe(2);
    expect(check.get(1e12 + 20 * hour)?.version).toBe("v0.2.0");
    await at(25);
    expect(calls).toBe(3);

    new UpdateCheck(config({ NOCAP_UPDATE_CHECK: "false" }), http).get();
    expect(calls).toBe(3);
  });
});
