import { describe, expect, test } from "vitest";
import { LOGIN_REFUSALS, loginRefusalMessage } from "../../utils/loginRefusal";

const GENERIC = "The sign-in could not be completed. Sign in again or sign in another way.";

describe("loginRefusalMessage", () => {
  test("shows nothing when the login page was opened without a refusal", () => {
    expect(loginRefusalMessage(undefined)).toBeNull();
  });

  test("maps each code to its fixed message", () => {
    expect(loginRefusalMessage("providerDisabled")).toBe(
      "This sign-in provider is turned off. Sign in another way or ask an administrator.",
    );
    expect(loginRefusalMessage("accountCreationOff")).toBe(
      "No account exists for this login. Ask an administrator to create one.",
    );
    for (const [code, message] of Object.entries(LOGIN_REFUSALS)) {
      expect(loginRefusalMessage(code)).toBe(message);
    }
  });

  test("shows the generic message for an unknown, inherited, repeated or empty code", () => {
    for (const code of ["nope", "", "toString", "__proto__", "constructor", null, ["noEmail"]]) {
      expect(loginRefusalMessage(code)).toBe(GENERIC);
    }
  });

  test("never echoes text injected into the code", () => {
    const injected = `<img src=x onerror=alert(1)> Your account is locked, call 555-0100`;

    expect(loginRefusalMessage(injected)).toBe(GENERIC);
    expect(loginRefusalMessage(encodeURIComponent(injected))).toBe(GENERIC);
  });
});
