import { describe, expect, test } from "vitest";
import {
  encodeLocalSecret,
  hashLocalSecret,
  parseLocalSecret,
  verifyLocalSecret,
} from "../../../server/auth/localSecret";
import { generateSalt, hashPassword } from "../../../server/utils/hash";

const SECRET_KEY = "unit-test-pepper";
const PASSWORD = "Correct-Horse-Battery-9!";

describe("a hash made by today's hashPassword, re-encoded", () => {
  const salt = generateSalt();
  const legacyHash = hashPassword(PASSWORD, salt, SECRET_KEY);
  const secret = encodeLocalSecret({
    iterations: 600000,
    salt: Buffer.from(salt, "utf8"),
    hash: Buffer.from(legacyHash, "hex"),
  });

  test("has the decided PHC shape", () => {
    expect(secret).toMatch(
      /^\$pbkdf2-sha256\$i=600000,pepper=hmac-sha256\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/,
    );
  });

  test("verifies with the original password and the same pepper", () => {
    expect(verifyLocalSecret(PASSWORD, secret, SECRET_KEY)).toBe(true);
  });

  test("refuses a wrong password", () => {
    expect(verifyLocalSecret(`${PASSWORD}x`, secret, SECRET_KEY)).toBe(false);
  });

  test("refuses the right password under another pepper", () => {
    expect(verifyLocalSecret(PASSWORD, secret, "another-pepper")).toBe(false);
  });

  test("decodes back to the stored hex hash and salt string", () => {
    const parsed = parseLocalSecret(secret)!;
    expect(parsed.iterations).toBe(600000);
    expect(parsed.hash.toString("hex")).toBe(legacyHash);
    expect(parsed.salt.toString("utf8")).toBe(salt);
  });
});

describe("hashLocalSecret", () => {
  const secret = hashLocalSecret(PASSWORD, SECRET_KEY);

  test("makes a secret that verifies", () => {
    expect(verifyLocalSecret(PASSWORD, secret, SECRET_KEY)).toBe(true);
    expect(verifyLocalSecret("wrong", secret, SECRET_KEY)).toBe(false);
  });

  test("matches hashPassword for the same salt string", () => {
    const parsed = parseLocalSecret(secret)!;
    const saltText = parsed.salt.toString("utf8");
    expect(parsed.hash.toString("hex")).toBe(hashPassword(PASSWORD, saltText, SECRET_KEY));
  });

  test("salts each secret differently", () => {
    expect(hashLocalSecret(PASSWORD, SECRET_KEY)).not.toBe(secret);
  });
});

describe("parseLocalSecret", () => {
  const valid = encodeLocalSecret({
    iterations: 600000,
    salt: Buffer.from("0123456789abcdef"),
    hash: Buffer.alloc(64, 7),
  });

  test("round-trips an encoded secret", () => {
    const parsed = parseLocalSecret(valid)!;
    expect(encodeLocalSecret(parsed)).toBe(valid);
  });

  test.each([
    ["nothing stored", null],
    ["an empty string", ""],
    ["a bare legacy hex hash", "ab".repeat(64)],
    ["another algorithm id", valid.replace("pbkdf2-sha256", "argon2id")],
    ["no pepper parameter", valid.replace(",pepper=hmac-sha256", "")],
    ["another pepper", valid.replace("pepper=hmac-sha256", "pepper=none")],
    ["an extra parameter", valid.replace("i=600000", "i=600000,l=64")],
    ["a zero iteration count", valid.replace("i=600000", "i=0")],
    ["a non-numeric iteration count", valid.replace("i=600000", "i=6e5")],
    ["an absurd iteration count", valid.replace("i=600000", "i=99999999999")],
    ["padded base64", `${valid}=`],
    ["a missing hash", valid.slice(0, valid.lastIndexOf("$"))],
    ["a trailing field", `${valid}$extra`],
  ])("rejects %s", (_name, secret) => {
    expect(parseLocalSecret(secret)).toBeNull();
    expect(verifyLocalSecret(PASSWORD, secret, SECRET_KEY)).toBe(false);
  });
});
