import { createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";

const PHC_ID = "pbkdf2-sha256";
const PEPPER = "hmac-sha256";
const ITERATIONS = 600_000;
const HASH_BYTES = 64;
const MAX_ITERATIONS = 10_000_000;
const UNPADDED_BASE64 = /^[A-Za-z0-9+/]+$/;

export interface LocalSecret {
  iterations: number;
  salt: Buffer;
  hash: Buffer;
}

const toB64 = (bytes: Buffer) => bytes.toString("base64").replace(/=+$/, "");

function fromB64(text: string): Buffer | null {
  if (!UNPADDED_BASE64.test(text)) return null;
  const bytes = Buffer.from(text, "base64");
  return toB64(bytes) === text ? bytes : null;
}

function derive(
  password: string,
  salt: Buffer,
  iterations: number,
  length: number,
  secretKey: string,
) {
  const peppered = createHmac("sha256", secretKey).update(password).digest();
  return pbkdf2Sync(peppered, salt, iterations, length, "sha256");
}

export function encodeLocalSecret({ iterations, salt, hash }: LocalSecret): string {
  return `$${PHC_ID}$i=${iterations},pepper=${PEPPER}$${toB64(salt)}$${toB64(hash)}`;
}

export function parseLocalSecret(secret: string | null | undefined): LocalSecret | null {
  if (!secret) return null;
  const parts = secret.split("$");
  if (parts.length !== 5 || parts[0] !== "" || parts[1] !== PHC_ID) return null;

  const params = new Map(parts[2].split(",").map((p) => p.split("=") as [string, string]));
  if (params.size !== 2 || params.get("pepper") !== PEPPER) return null;
  const rounds = params.get("i") ?? "";
  if (!/^[1-9]\d*$/.test(rounds)) return null;
  const iterations = Number(rounds);
  if (iterations > MAX_ITERATIONS) return null;

  const salt = fromB64(parts[3]);
  const hash = fromB64(parts[4]);
  if (!salt || !hash) return null;
  return { iterations, salt, hash };
}

export function hashLocalSecret(password: string, secretKey: string): string {
  const salt = Buffer.from(randomBytes(16).toString("hex"), "utf8");
  const hash = derive(password, salt, ITERATIONS, HASH_BYTES, secretKey);
  return encodeLocalSecret({ iterations: ITERATIONS, salt, hash });
}

export function verifyLocalSecret(
  password: string,
  secret: string | null | undefined,
  secretKey: string,
): boolean {
  const parsed = parseLocalSecret(secret);
  if (!parsed) return false;
  const candidate = derive(password, parsed.salt, parsed.iterations, parsed.hash.length, secretKey);
  return timingSafeEqual(candidate, parsed.hash);
}
