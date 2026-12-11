import { describe, expect, test } from "vitest";
import { heldLoginNotice, profileConnectNotice } from "../../utils/identityConnect";

describe("heldLoginNotice", () => {
  test("confirms a connected held login", () => {
    expect(heldLoginNotice("connected")).toMatchObject({ type: "success" });
  });

  test("reports a refusal as an error", () => {
    expect(heldLoginNotice("providerDisabled")).toEqual({
      type: "error",
      title: "Connect a login",
      message: "The held login's sign-in provider is turned off. It was not connected.",
    });
  });

  test("ignores anything that is not an outcome, inherited names included", () => {
    for (const code of [undefined, "", "toString", "constructor", ["connected"]]) {
      expect(heldLoginNotice(code)).toBeNull();
    }
  });
});

describe("profileConnectNotice", () => {
  test("a bind and an existing connection are successes", () => {
    expect(profileConnectNotice("bound")).toMatchObject({ type: "success" });
    expect(profileConnectNotice("alreadyConnected")).toMatchObject({ type: "success" });
  });

  test("a refusal is an error with the refusal's message", () => {
    expect(profileConnectNotice("providerAlreadyHeld")).toEqual({
      type: "error",
      title: "Connect a sign-in",
      message: "This account already has a sign-in through this provider.",
    });
  });

  test("ignores an unknown code, and the confirm step is no notice", () => {
    expect(profileConnectNotice("__proto__")).toBeNull();
    expect(profileConnectNotice("confirm")).toBeNull();
  });

  test("a connect from another session or out of time is an error", () => {
    expect(profileConnectNotice("otherSession")).toMatchObject({ type: "error" });
    expect(profileConnectNotice("expired")).toMatchObject({ type: "error" });
  });
});
