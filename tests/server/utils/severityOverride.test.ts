import { describe, expect, test } from "vitest";
import { severityOverrideNeedsJustification } from "../../../server/utils/severityOverride";

const none = { severityOverride: null, severityOverrideJustification: null };
const justified = {
  severityOverride: "high",
  severityOverrideJustification: "Exposed to the internet",
};
const unjustified = { severityOverride: "high", severityOverrideJustification: null };

describe("severityOverrideNeedsJustification", () => {
  test("refuses a new override without a justification", () => {
    expect(severityOverrideNeedsJustification(none, { severityOverride: "high" })).toBe(true);
    expect(
      severityOverrideNeedsJustification(none, {
        severityOverride: "high",
        severityOverrideJustification: null,
      }),
    ).toBe(true);
    expect(
      severityOverrideNeedsJustification(none, {
        severityOverride: "high",
        severityOverrideJustification: "   ",
      }),
    ).toBe(true);
  });

  test("accepts a new override with a justification", () => {
    expect(
      severityOverrideNeedsJustification(none, {
        severityOverride: "high",
        severityOverrideJustification: "Exposed to the internet",
      }),
    ).toBe(false);
  });

  test("refuses a changed override when the justification is blanked", () => {
    expect(
      severityOverrideNeedsJustification(justified, {
        severityOverride: "low",
        severityOverrideJustification: "",
      }),
    ).toBe(true);
  });

  test("refuses a changed override that does not send its own justification", () => {
    expect(severityOverrideNeedsJustification(justified, { severityOverride: "low" })).toBe(true);
  });

  test("accepts a changed override that sends a justification", () => {
    expect(
      severityOverrideNeedsJustification(justified, {
        severityOverride: "low",
        severityOverrideJustification: "Isolated enclave",
      }),
    ).toBe(false);
  });

  test("keeps the stored justification when an unchanged override omits it", () => {
    expect(severityOverrideNeedsJustification(justified, { severityOverride: "high" })).toBe(false);
    expect(severityOverrideNeedsJustification(justified, {})).toBe(false);
  });

  test("refuses a changed override when the stored one never had a justification", () => {
    expect(severityOverrideNeedsJustification(unjustified, { severityOverride: "low" })).toBe(true);
  });

  test("accepts an unchanged override that was stored without a justification", () => {
    expect(severityOverrideNeedsJustification(unjustified, {})).toBe(false);
    expect(
      severityOverrideNeedsJustification(unjustified, {
        severityOverride: "high",
        severityOverrideJustification: "",
      }),
    ).toBe(false);
  });

  test("refuses removing the justification from an unchanged override", () => {
    expect(
      severityOverrideNeedsJustification(justified, {
        severityOverride: "high",
        severityOverrideJustification: "",
      }),
    ).toBe(true);
    expect(
      severityOverrideNeedsJustification(justified, { severityOverrideJustification: null }),
    ).toBe(true);
  });

  test("accepts a request without an override", () => {
    expect(severityOverrideNeedsJustification(none, {})).toBe(false);
    expect(severityOverrideNeedsJustification(none, { severityOverride: null })).toBe(false);
    expect(severityOverrideNeedsJustification(justified, { severityOverride: null })).toBe(false);
  });
});
