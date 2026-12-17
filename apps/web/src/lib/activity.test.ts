import { describe, expect, it } from "vitest";
import { describeActivity } from "./activity";

describe("describeActivity", () => {
  it("names the thing that changed", () => {
    const entry = { action: "project.deleted", metadata: { name: "Shop" } };
    expect(describeActivity(entry)).toEqual({ text: "Deleted the project Shop", warn: false });
    const domain = { action: "domain.created", metadata: { hostname: "shop.example.com" } };
    expect(describeActivity(domain).text).toBe("Added the domain shop.example.com");
  });

  it("points out failed and unfamiliar sign-ins", () => {
    expect(describeActivity({ action: "auth.login_failed", metadata: null }).warn).toBe(true);
    const metadata = { device: "Chrome on Windows", newDevice: true };
    expect(describeActivity({ action: "auth.login", metadata })).toEqual({
      text: "Signed in from a new device, Chrome on Windows",
      warn: true,
    });
  });

  it("still shows actions it does not know", () => {
    expect(describeActivity({ action: "backup.run_started", metadata: null }).text).toBe(
      "backup run started",
    );
  });
});
