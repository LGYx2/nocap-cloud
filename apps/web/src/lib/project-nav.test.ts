import { describe, expect, it } from "vitest";
import { mainSection, monitoringPage, projectSection } from "./project-nav";

describe("menu items", () => {
  it("finds the item of a project page", () => {
    expect(projectSection("/projects/1")).toBe("services");
    expect(projectSection("/apps/1")).toBe("services");
    expect(projectSection("/projects/1/domains")).toBe("domains");
    expect(projectSection("/projects/1/settings")).toBe("settings");
    expect(projectSection("/databases/1")).toBe("databases");
    expect(projectSection("/monitoring")).toBe("monitoring");
  });

  it("stays on the same page of Monitoring when the project changes", () => {
    expect(monitoringPage("/monitoring/alerts")).toBe("/monitoring/alerts");
    expect(monitoringPage("/monitoring/incidents/1")).toBeUndefined();
    expect(monitoringPage("/databases")).toBeUndefined();
  });

  it("finds the item of the main menu", () => {
    expect(mainSection("/")).toBe("/");
    expect(mainSection("/git")).toBe("/git");
    expect(mainSection("/security")).toBe("/settings");
    expect(mainSection("/activity")).toBe("/settings");
  });
});
