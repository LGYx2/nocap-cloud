import { describe, expect, it } from "vitest";
import { parseDotenv, planImport } from "./dotenv";

const read = (text: string) => Object.fromEntries(parseDotenv(text).map((v) => [v.key, v.value]));

describe("parseDotenv", () => {
  it("reads names and values, and leaves comments out", () => {
    expect(
      read(
        [
          "# Storefront",
          "SITE=https://acme.example/#top",
          "export PORT = 3000 # for local use",
          "EMPTY=",
          "NOTHING= # later",
          "not a variable",
          "SITE=https://acme.example/b",
        ].join("\r\n"),
      ),
    ).toEqual({ SITE: "https://acme.example/b", PORT: "3000", EMPTY: "", NOTHING: "" });
  });

  it("reads quotes, line breaks and JSON", () => {
    expect(
      read(
        [
          'A="two words" # note',
          "B='keeps \\n as it is'",
          'C="line\\nbreak"',
          'D="{"a":1}"',
          'KEY="-----BEGIN-----',
          "abc=",
          '-----END-----"',
          "LAST=1",
        ].join("\n"),
      ),
    ).toEqual({
      A: "two words",
      B: "keeps \\n as it is",
      C: "line\nbreak",
      D: '{"a":1}',
      KEY: "-----BEGIN-----\nabc=\n-----END-----",
      LAST: "1",
    });
  });

  it("does not lose the rest of the file to a quote that never closes", () => {
    expect(read(`A="open\nB=2`)).toEqual({ A: '"open', B: "2" });
    expect(read(`A="\nB=2`)).toEqual({ A: '"', B: "2" });
  });
});

describe("planImport", () => {
  it("says what happens to each one", () => {
    const vars = parseDotenv("NEXT_PUBLIC_SITE=a\nSMTP=b\nDATABASE_URL=c\nCI=1\nVERCEL_ENV=x");
    const plan = planImport(
      vars,
      ["NEXT_PUBLIC_SITE"],
      [{ variable: "DATABASE_URL", databaseName: "shop-db" }],
    );
    expect(plan.map((v) => v.action)).toEqual(["replace", "new", "skip", "skip", "skip"]);
    expect(plan[0]?.detail).toBe("Build and running app");
    expect(plan[1]?.detail).toBe("Running app only");
    expect(plan[2]?.detail).toContain("shop-db");
  });
});
