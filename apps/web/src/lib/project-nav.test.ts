import { describe, expect, it } from "vitest";
import { mainSection, projectSection } from "./project-nav";

describe("menu items", () => {
  it("finds the item of a project page", () => {
    expect(projectSection("/projects/1")).toBe("services");
    expect(projectSection("/apps/1")).toBe("services");
    expect(projectSection("/projects/1/domains")).toBe("domains");
    expect(projectSection("/projects/1/settings")).toBe("settings");
    expect(projectSection("/databases/1")).toBe("databases");
    expect(projectSection("/monitoring")).toBe("monitoring");
  });

  it("finds the item of the main menu", () => {
    expect(mainSection("/")).toBe("/");
    expect(mainSection("/git")).toBe("/git");
    expect(mainSection("/security")).toBe("/settings");
    expect(mainSection("/activity")).toBe("/settings");
  });
});
