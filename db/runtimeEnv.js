import { loadDotEnv } from "./env.js";

// Nitro reads NUXT_* settings during module initialization, before plugins run.
// Keep the server and the database CLI on the same runtime configuration.
loadDotEnv();
for (const name of [
  "SQLITE",
  "DATABASE_URL",
  "DATABASE_HOST",
  "DATABASE_PORT",
  "DATABASE_USER",
  "DATABASE_PASSWORD",
  "DATABASE_NAME",
  "SECRET_KEY",
]) {
  const key = name === "SQLITE" ? "NUXT_USESQLITE" : "NUXT_" + name;
  if (process.env[name] !== undefined) process.env[key] = process.env[name];
}
