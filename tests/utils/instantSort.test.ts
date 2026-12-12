import { describe, expect, test } from "vitest";
import { compareInstantsUnreadableLast } from "../../utils/instantSort";

const sortDates = (dates: string[], descending: boolean) =>
  [...dates].sort((a, b) => compareInstantsUnreadableLast(a, b, descending));

describe("compareInstantsUnreadableLast", () => {
  test("orders parseable dates by instant in both directions", () => {
    const dates = [
      "2026-12-11T06:00:00.000Z",
      "2026-12-10T06:00:00.000Z",
      "2026-12-12T06:00:00.000Z",
    ];

    expect(sortDates(dates, false)).toEqual([
      "2026-12-10T06:00:00.000Z",
      "2026-12-11T06:00:00.000Z",
      "2026-12-12T06:00:00.000Z",
    ]);
    expect(sortDates(dates, true)).toEqual([
      "2026-12-12T06:00:00.000Z",
      "2026-12-11T06:00:00.000Z",
      "2026-12-10T06:00:00.000Z",
    ]);
  });

  test("treats a local-offset value and a Z value of the same instant as equal", () => {
    expect(
      compareInstantsUnreadableLast(
        "2026-12-11T07:00:00.000+02:00",
        "2026-12-11T05:00:00.000Z",
        false,
      ),
    ).toBe(0);
  });

  test("puts an unparseable value last when ascending", () => {
    const dates = ["not a date", "2026-12-12T06:00:00.000Z", "2026-12-10T06:00:00.000Z"];

    expect(sortDates(dates, false)).toEqual([
      "2026-12-10T06:00:00.000Z",
      "2026-12-12T06:00:00.000Z",
      "not a date",
    ]);
  });

  test("puts an unparseable value last when descending", () => {
    const dates = ["2026-12-10T06:00:00.000Z", "not a date", "2026-12-12T06:00:00.000Z"];

    expect(sortDates(dates, true)).toEqual([
      "2026-12-12T06:00:00.000Z",
      "2026-12-10T06:00:00.000Z",
      "not a date",
    ]);
  });
});
