import { describe, expect, test, vi } from "vitest";
import { normalizeCciControlIndex } from "../../../server/utils/cciMapping";

vi.mock("~/db/models", () => ({ CciItem: {}, CciReference: {} }));

describe("normalizeCciControlIndex", () => {
  test.each([
    ["SI-3", "SI-3"],
    ["SI-3 a", "SI-3"],
    ["SI-3 c 1", "SI-3"],
    ["AC-1 a 1 (a)", "AC-1"],
    ["AC-1.1 (i)", "AC-1"],
    ["si-2 (6)", "SI-2(6)"],
    ["SI-2 (6) (a)", "SI-2(6)"],
    ["AC-2 (1)", "AC-2(1)"],
    ["CP-4 (4).1", "CP-4(4)"],
  ])("maps the reference %s to the row %s", (index, expected) => {
    expect(normalizeCciControlIndex(index)).toBe(expected);
  });

  test.each([
    ["IA-13 (01)", "IA-13(1)"],
    ["IA-13 (03) (a)", "IA-13(3)"],
    ["AC-01", "AC-1"],
    ["AC-00 (010)", "AC-0(10)"],
  ])("strips the zero padding from %s", (index, expected) => {
    expect(normalizeCciControlIndex(index)).toBe(expected);
  });

  test.each(["", "CP-4 (4)4", "CA-5-1 (iii)", "SA-11 (*2).1", "SI-3 and more text", "ABC-1"])(
    "returns null for %j, which is not a control reference",
    (index) => {
      expect(normalizeCciControlIndex(index)).toBeNull();
    },
  );

  test.each([
    ["a long run of zeros in the control number", `AC-${"0".repeat(100_000)}X`],
    ["a long run of zeros in the enhancement number", `AC-1 (${"0".repeat(100_000)}X`],
  ])("rejects %s without backtracking over it", (_shape, index) => {
    const started = performance.now();
    expect(normalizeCciControlIndex(index)).toBeNull();
    expect(performance.now() - started).toBeLessThan(250);
  });
});
