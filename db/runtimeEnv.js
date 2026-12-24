import { loadDotEnv } from "./env.js";

// Nitro reads NUXT_* settings during module initialization, before plugins run.
// Keep the server and the database CLI on the same runtime configuration: load
// .env the way the CLI does, then copy the documented names into the NUXT_* ones
// Nitro reads. A NUXT_* value supplied directly is left as it is.
loadDotEnv();
const mappings = [
  ["SQLITE", "NUXT_USESQLITE"],
  ["USE_SQLITE", "NUXT_USESQLITE"],
  ["DATABASE_URL", "NUXT_DATABASE_URL"],
  ["DATABASE_HOST", "NUXT_DATABASE_HOST"],
  ["DATABASE_PORT", "NUXT_DATABASE_PORT"],
  ["DATABASE_USER", "NUXT_DATABASE_USER"],
  ["DATABASE_PASSWORD", "NUXT_DATABASE_PASSWORD"],
  ["DATABASE_NAME", "NUXT_DATABASE_NAME"],
  ["SECRET_KEY", "NUXT_SECRET_KEY"],
];
for (const [name, key] of mappings) {
  if (process.env[key] === undefined && process.env[name] !== undefined) process.env[key] = process.env[name];
}
