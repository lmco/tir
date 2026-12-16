import { describe, expect, test } from "vitest";
import { redirectState, startedAsConnect } from "../../../server/auth/redirectState";

describe("the state a provider redirect carries", () => {
  test("names the provider before the tilde for either purpose", () => {
    expect(redirectState("oidc:1", "r4nd0m")).toBe("oidc:1~r4nd0m");
    expect(redirectState("oauth:2", "r4nd0m", "connect")).toBe("oauth:2~connect.r4nd0m");
  });

  test("marks a connect and only a connect", () => {
    expect(startedAsConnect(redirectState("oidc:1", "r4nd0m", "connect"))).toBe(true);
    expect(startedAsConnect(redirectState("oidc:1", "r4nd0m", "login"))).toBe(false);
    expect(startedAsConnect(redirectState("oidc:1", "connect"))).toBe(false);
  });

  test("a state without a provider part is no connect", () => {
    expect(startedAsConnect("connect.r4nd0m")).toBe(false);
  });
});
