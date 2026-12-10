import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getRequestHeader } from "h3";
import { DateTime } from "luxon";
import {
  MAX_TOKEN_LIFETIME_DAYS,
  generateToken,
  hashToken,
  parseExpiration,
  readBearerToken,
} from "~/server/utils/token";

vi.mock("~/db/models", () => ({ Token: {} }));

const NOW = DateTime.fromISO("2026-12-10T15:30:00");
const withHeaders = (headers: Record<string, string>) => ({ node: { req: { headers } } }) as never;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW.toJSDate());
  vi.stubGlobal("getRequestHeader", getRequestHeader);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("generateToken", () => {
  test("returns the tir_ prefix followed by 256 random bits in base64url", () => {
    const { token } = generateToken();

    expect(token).toMatch(/^tir_[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token.slice(4), "base64url")).toHaveLength(32);
  });

  test("returns a different token on every call", () => {
    const tokens = new Set(Array.from({ length: 50 }, () => generateToken().token));

    expect(tokens.size).toBe(50);
  });

  test("returns the hash that is stored and a 12 character display prefix", () => {
    const { token, tokenHash, prefix } = generateToken();

    expect(tokenHash).toBe(hashToken(token));
    expect(prefix).toBe(token.slice(0, 12));
  });
});

describe("hashToken", () => {
  test("is the SHA-256 of the token in hex", () => {
    expect(hashToken("tir_example")).toBe(createHash("sha256").update("tir_example").digest("hex"));
    expect(hashToken("tir_example")).toMatch(/^[0-9a-f]{64}$/);
  });

  test("differs for tokens that differ in one character", () => {
    expect(hashToken("tir_a")).not.toBe(hashToken("tir_b"));
  });
});

describe("parseExpiration", () => {
  const day = (offset: number) => NOW.plus({ days: offset }).toISODate() as string;

  test("accepts a date and expires at the end of that day", () => {
    expect(parseExpiration(day(30))?.toISO()).toBe(NOW.plus({ days: 30 }).endOf("day").toISO());
  });

  test("accepts today, which still has time left", () => {
    expect(parseExpiration(day(0))?.toISO()).toBe(NOW.endOf("day").toISO());
  });

  test("refuses a date in the past", () => {
    expect(parseExpiration(day(-1))).toBeNull();
  });

  test(`ends a token for the date ${MAX_TOKEN_LIFETIME_DAYS} days ahead at that moment, not at the end of the day`, () => {
    expect(parseExpiration(day(MAX_TOKEN_LIFETIME_DAYS))?.toISO()).toBe(
      NOW.plus({ days: MAX_TOKEN_LIFETIME_DAYS }).toISO(),
    );
  });

  test("still expires at the end of the day one day earlier", () => {
    expect(parseExpiration(day(MAX_TOKEN_LIFETIME_DAYS - 1))?.toISO()).toBe(
      NOW.plus({ days: MAX_TOKEN_LIFETIME_DAYS - 1 })
        .endOf("day")
        .toISO(),
    );
  });

  test(`refuses a date more than ${MAX_TOKEN_LIFETIME_DAYS} days ahead`, () => {
    expect(parseExpiration(day(MAX_TOKEN_LIFETIME_DAYS + 1))).toBeNull();
    expect(parseExpiration(day(MAX_TOKEN_LIFETIME_DAYS + 30))).toBeNull();
  });

  test.each([["not-a-date"], [""], [undefined], [null], [20270101], [{}]])(
    "refuses %j",
    (value) => {
      expect(parseExpiration(value)).toBeNull();
    },
  );
});

describe("readBearerToken", () => {
  test("reads a tir_ token from the Authorization header", () => {
    expect(readBearerToken(withHeaders({ authorization: "Bearer tir_abc123" }))).toBe("tir_abc123");
  });

  test("accepts the scheme in any case and extra spaces after it", () => {
    expect(readBearerToken(withHeaders({ authorization: "bearer   tir_abc123" }))).toBe(
      "tir_abc123",
    );
  });

  test.each([
    ["no header", {}],
    ["an empty header", { authorization: "" }],
    ["another scheme", { authorization: "Basic tir_abc123" }],
    ["a bearer value without the tir_ prefix", { authorization: "Bearer eyJhbGciOi" }],
    ["a bare token with no scheme", { authorization: "tir_abc123" }],
    ["a value with a second part", { authorization: "Bearer tir_abc123 extra" }],
  ])("ignores %s", (_, headers) => {
    expect(readBearerToken(withHeaders(headers as Record<string, string>))).toBeUndefined();
  });
});
