import { describe, expect, test } from "vitest";

import {
  latestOverridesForSystem,
  type ImportedStigOverride,
} from "../../../server/utils/stigOverrideImport";

const override = (fields: Partial<ImportedStigOverride>): ImportedStigOverride => ({
  id: 1,
  type: "severity",
  value: "CAT II",
  lastUpdate: "2026-01-15T00:00:00.000Z",
  SystemId: 7,
  StigDatumId: 100,
  ...fields,
});

describe("latestOverridesForSystem", () => {
  test("keeps the latest lastUpdate when the stale row is last in the file", () => {
    const result = latestOverridesForSystem(
      [
        override({ id: 1, value: "CAT I", lastUpdate: "2026-06-01T00:00:00.000Z" }),
        override({ id: 2, value: "CAT II", lastUpdate: "2026-01-15T00:00:00.000Z" }),
      ],
      7,
    );

    expect(result.map((o) => o.value)).toEqual(["CAT I"]);
  });

  test("keeps the highest id when lastUpdate ties", () => {
    const result = latestOverridesForSystem(
      [override({ id: 5, value: "CAT I" }), override({ id: 3, value: "CAT III" })],
      7,
    );

    expect(result.map((o) => o.id)).toEqual([5]);
  });

  test("ranks an empty or missing lastUpdate below any dated row", () => {
    const result = latestOverridesForSystem(
      [
        override({ id: 1, value: "CAT I", lastUpdate: "2020-01-01T00:00:00.000Z" }),
        override({ id: 2, value: "CAT II", lastUpdate: "" }),
        override({ id: 3, value: "CAT III", lastUpdate: null }),
      ],
      7,
    );

    expect(result.map((o) => o.value)).toEqual(["CAT I"]);
  });

  test("compares instants, not strings, across UTC offsets", () => {
    const result = latestOverridesForSystem(
      [
        override({ id: 1, value: "CAT I", lastUpdate: "2026-06-01T01:00:00.000+00:00" }),
        override({ id: 2, value: "CAT II", lastUpdate: "2026-06-01T02:00:00.000+05:00" }),
      ],
      7,
    );

    expect(result.map((o) => o.value)).toEqual(["CAT I"]);
  });

  test("keeps separate winners per type and per rule", () => {
    const result = latestOverridesForSystem(
      [
        override({ id: 1, type: "severity" }),
        override({ id: 2, type: "status" }),
        override({ id: 3, type: "severity", StigDatumId: 101 }),
      ],
      7,
    );

    expect(result.map((o) => o.id).sort()).toEqual([1, 2, 3]);
  });

  test("drops overrides that belong to another system", () => {
    const result = latestOverridesForSystem(
      [
        override({ id: 1, value: "CAT II" }),
        override({ id: 2, value: "CAT I", SystemId: 8, lastUpdate: "2026-09-01T00:00:00.000Z" }),
      ],
      7,
    );

    expect(result.map((o) => o.id)).toEqual([1]);
  });
});
