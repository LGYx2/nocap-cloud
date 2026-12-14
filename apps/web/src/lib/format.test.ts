import { describe, expect, it } from "vitest";
import { dayLabel, initials, timeAgo } from "./format";

describe("initials", () => {
  it("uses the first and last name", () => {
    expect(initials("Ana Maria Silva")).toBe("AS");
  });

  it("uses two letters of a single name", () => {
    expect(initials("ana")).toBe("AN");
  });

  it("falls back to a question mark", () => {
    expect(initials("   ")).toBe("?");
  });
});

describe("timeAgo", () => {
  const now = new Date("2026-11-07T12:00:00Z");

  it("says just now for the last minute", () => {
    expect(timeAgo("2026-11-07T11:59:30Z", now)).toBe("just now");
  });

  it("uses the largest unit that fits", () => {
    expect(timeAgo("2026-11-07T09:00:00Z", now)).toBe("3 hours ago");
    expect(timeAgo("2026-11-06T12:00:00Z", now)).toBe("yesterday");
  });
});

describe("dayLabel", () => {
  const now = new Date(2026, 0, 1, 9, 0);
  const at = (...date: [number, number, number, number]) => new Date(...date).toISOString();

  it("names the last two days and dates the rest", () => {
    expect(dayLabel(at(2026, 0, 1, 0), now)).toBe("Today");
    expect(dayLabel(at(2025, 11, 31, 23), now)).toBe("Yesterday");
    expect(dayLabel(at(2025, 11, 30, 23), now)).toBe("30 December 2025");
    expect(dayLabel(at(2026, 0, 1, 9), new Date(2026, 5, 1))).toBe("1 January");
  });
});
