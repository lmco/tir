import { loadDotEnv } from "./env.js";

// Nitro reads NUXT_* settings during module initialization, before plugins run.
// Keep the server and the database CLI on the same runtime configuration: load
// .env the way the CLI does, then copy the documented names into the NUXT_* ones
// Nitro reads. A NUXT_* value supplied directly is left as it is, and an empty
// value is treated as unset, as the CLI treats it.
//
// Nitro parses every NUXT_* value as JSON-like text, so a secret or password
// made of digits would arrive as a number. Text settings are JSON-encoded to
// keep them strings; the SQLite flag and the port are meant to be parsed.
loadDotEnv();
const mappings = [
  ["SQLITE", "NUXT_USESQLITE", false],
  ["USE_SQLITE", "NUXT_USESQLITE", false],
  ["DATABASE_URL", "NUXT_DATABASE_URL", true],
  ["DATABASE_HOST", "NUXT_DATABASE_HOST", true],
  ["DATABASE_PORT", "NUXT_DATABASE_PORT", false],
  ["DATABASE_USER", "NUXT_DATABASE_USER", true],
  ["DATABASE_PASSWORD", "NUXT_DATABASE_PASSWORD", true],
  ["DATABASE_NAME", "NUXT_DATABASE_NAME", true],
  ["SECRET_KEY", "NUXT_SECRET_KEY", true],
];
for (const [name, key, text] of mappings) {
  const value = process.env[name];
  if (process.env[key] !== undefined || value === undefined || value === "") continue;
  process.env[key] = text ? JSON.stringify(value) : value;
}
