import { describe, expect, it } from "vitest";
import { recordName } from "./domains";

describe("recordName", () => {
  it.each([
    ["example.com", "@"],
    ["www.example.com", "www"],
    ["a.b.example.com", "a.b"],
    ["loja.co.mz", "@"],
    ["www.loja.co.mz", "www"],
  ])("%s is %s", (hostname, name) => {
    expect(recordName(hostname)).toBe(name);
  });
});
