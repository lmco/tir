import { describe, expect, test } from "vitest";

import { latestByInstant } from "../../../server/utils/latestByInstant";

describe("latestByInstant", () => {
  test("returns the latest timestamp wherever it sits in the list", () => {
    const result = latestByInstant([
      "2026-01-15T00:00:00.000Z",
      "2026-06-01T00:00:00.000Z",
      "2026-03-01T00:00:00.000Z",
    ]);

    expect(result).toBe("2026-06-01T00:00:00.000Z");
  });

  test("compares instants, not strings, across UTC offsets", () => {
    const result = latestByInstant([
      "2026-06-01T01:00:00.000+00:00",
      "2026-06-01T02:00:00.000+05:00",
    ]);

    expect(result).toBe("2026-06-01T01:00:00.000+00:00");
  });

  test("returns the winner exactly as it was written", () => {
    const result = latestByInstant(["2026-06-01T08:30:00.000-05:00", "2026-06-01T00:00:00.000Z"]);

    expect(result).toBe("2026-06-01T08:30:00.000-05:00");
  });

  test("skips empty, missing and unparseable values", () => {
    const result = latestByInstant(["", null, undefined, "not a date", "2020-01-01T00:00:00.000Z"]);

    expect(result).toBe("2020-01-01T00:00:00.000Z");
  });

  test("returns null when nothing is a date", () => {
    expect(latestByInstant([])).toBeNull();
    expect(latestByInstant(["", null, undefined])).toBeNull();
  });

  test("keeps the first of two equal instants, so repeated polls agree", () => {
    const result = latestByInstant([
      "2026-06-01T01:00:00.000+00:00",
      "2026-06-01T02:00:00.000+01:00",
    ]);

    expect(result).toBe("2026-06-01T01:00:00.000+00:00");
  });
});
