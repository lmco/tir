import { expect, test } from "vitest";
import { buildDbConfigFromEnv } from "../../../db/dbConfig.js";
import { execFileSync } from "node:child_process";

test.each([true, "true", "TRUE"])("uses SQLite with the runtime setting %s", (value) => {
  expect(buildDbConfigFromEnv({ SQLITE: value })).toEqual({
    dialect: "sqlite",
    storage: "data/tirdb.sqlite",
  });
});

test("the production preload maps documented variables before Nitro reads them", () => {
  const output = execFileSync(
    process.execPath,
    [
      "--import",
      "./db/runtimeEnv.mjs",
      "-e",
      "console.log(JSON.stringify([process.env.NUXT_USESQLITE, process.env.NUXT_DATABASE_HOST, process.env.NUXT_SECRET_KEY]))",
    ],
    {
      env: { ...process.env, SQLITE: "false", DATABASE_HOST: "test-db", SECRET_KEY: "test-only" },
      encoding: "utf8",
    },
  );
  expect(JSON.parse(output)).toEqual(["false", "test-db", "test-only"]);
});
