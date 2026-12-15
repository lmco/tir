import { describe, expect, test } from "vitest";
import { AUDIT_EVENTS } from "../../../server/audit/catalog";
import { readAuditSettings } from "../../../server/audit/settings";
import { resolveSourceAddress } from "../../../server/audit/sourceAddress";

describe("resolveSourceAddress", () => {
  test("at depth 0 a forged header does not change the source", () => {
    expect(resolveSourceAddress("10.0.0.9", "203.0.113.7", 0)).toEqual({
      sourceIp: "10.0.0.9",
      forwardedFor: "203.0.113.7",
    });
  });

  test("an IPv4 peer on a dual-stack socket is written as IPv4", () => {
    expect(resolveSourceAddress("::ffff:10.0.0.9", undefined, 0)).toEqual({ sourceIp: "10.0.0.9" });
    expect(resolveSourceAddress("2001:db8::1", undefined, 0)).toEqual({ sourceIp: "2001:db8::1" });
  });

  test("at depth N the source is the entry N from the right", () => {
    const header = "198.51.100.1, 203.0.113.7, 10.0.0.2";
    expect(resolveSourceAddress("10.0.0.9", header, 1).sourceIp).toBe("10.0.0.2");
    expect(resolveSourceAddress("10.0.0.9", header, 2).sourceIp).toBe("203.0.113.7");
  });

  test("a header shorter than the depth falls back to the socket peer", () => {
    expect(resolveSourceAddress("10.0.0.9", "203.0.113.7", 2).sourceIp).toBe("10.0.0.9");
    expect(resolveSourceAddress("10.0.0.9", undefined, 1)).toEqual({ sourceIp: "10.0.0.9" });
  });

  test("a trusted entry that is not an IP address falls back to the socket peer", () => {
    const junk = "x".repeat(5000);
    expect(resolveSourceAddress("10.0.0.9", junk, 1)).toEqual({
      sourceIp: "10.0.0.9",
      forwardedFor: junk.slice(0, 512),
    });
    expect(resolveSourceAddress("10.0.0.9", "unknown", 1).sourceIp).toBe("10.0.0.9");
  });

  test("an empty trusted entry keeps its position and falls back to the socket peer", () => {
    expect(resolveSourceAddress("10.0.0.9", "198.51.100.1, , 10.0.0.2", 2)).toEqual({
      sourceIp: "10.0.0.9",
      forwardedFor: "198.51.100.1, , 10.0.0.2",
    });
    expect(resolveSourceAddress("10.0.0.9", "198.51.100.1,,10.0.0.2", 3).sourceIp).toBe(
      "198.51.100.1",
    );
    expect(resolveSourceAddress("10.0.0.9", "203.0.113.7,", 1).sourceIp).toBe("10.0.0.9");
    expect(resolveSourceAddress("10.0.0.9", ["198.51.100.1", "", "10.0.0.2"], 2).sourceIp).toBe(
      "10.0.0.9",
    );
    expect(resolveSourceAddress("10.0.0.9", "", 1)).toEqual({ sourceIp: "10.0.0.9" });
  });

  test("a port on a trusted entry is dropped", () => {
    expect(resolveSourceAddress("10.0.0.9", "203.0.113.7:51234", 1).sourceIp).toBe("203.0.113.7");
    expect(resolveSourceAddress("10.0.0.9", "[2001:db8::1]:51234", 1).sourceIp).toBe("2001:db8::1");
    expect(resolveSourceAddress("10.0.0.9", "2001:db8::1", 1).sourceIp).toBe("2001:db8::1");
  });

  test("the raw header is kept only when it differs from the source", () => {
    expect(resolveSourceAddress("10.0.0.9", "203.0.113.7", 1)).toEqual({ sourceIp: "203.0.113.7" });
    expect(resolveSourceAddress("10.0.0.9", ["198.51.100.1", "203.0.113.7"], 1)).toEqual({
      sourceIp: "203.0.113.7",
      forwardedFor: "198.51.100.1, 203.0.113.7",
    });
  });
});

describe("readAuditSettings", () => {
  test("defaults to strict and depth 0", () => {
    expect(readAuditSettings({})).toEqual({
      failurePolicy: "strict",
      trustedProxyDepth: 0,
      problems: [],
    });
  });

  test("reads both settings", () => {
    const settings = readAuditSettings({
      AUDIT_FAILURE_POLICY: " Available ",
      TRUSTED_PROXY_DEPTH: "2",
    });
    expect(settings).toEqual({ failurePolicy: "available", trustedProxyDepth: 2, problems: [] });
  });

  test("a value it cannot read falls back to the default and is reported", () => {
    const settings = readAuditSettings({ AUDIT_FAILURE_POLICY: "off", TRUSTED_PROXY_DEPTH: "-1" });
    expect(settings.failurePolicy).toBe("strict");
    expect(settings.trustedProxyDepth).toBe(0);
    expect(settings.problems).toHaveLength(2);
  });
});

describe("the event catalog", () => {
  test("an event that can be refused for its entry declares the failure outcome", () => {
    for (const [action, outcomes] of Object.entries(AUDIT_EVENTS)) {
      const rules: { write: string; stored: boolean }[] = Object.values(outcomes);
      if (!rules.some((rule) => rule.write !== "bestEffort")) continue;
      expect(outcomes, action).toHaveProperty("failure");
      expect((outcomes as any).failure.stored, action).toBe(false);
    }
  });
});
