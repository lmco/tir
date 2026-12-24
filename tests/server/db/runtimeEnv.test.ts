import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { destr } from "destr";
import { expect, test } from "vitest";
import { buildDbConfigFromEnv } from "../../../db/dbConfig.js";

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
      "./db/runtimeEnv.js",
      "-e",
      "console.log(JSON.stringify([process.env.NUXT_USESQLITE, process.env.NUXT_DATABASE_HOST, process.env.NUXT_SECRET_KEY]))",
    ],
    {
      env: { ...process.env, SQLITE: "false", DATABASE_HOST: "test-db", SECRET_KEY: "123456" },
      encoding: "utf8",
    },
  );
  const nitroReads = JSON.parse(output).map((value: string) => destr(value));
  expect(nitroReads).toEqual([false, "test-db", "123456"]);
});

test("the production preload reads .env like the database CLI, with the environment winning", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "tir-runtime-env-"));
  writeFileSync(path.join(cwd, ".env"), "DATABASE_HOST=from-dotenv\nDATABASE_NAME=from-dotenv\n");
  const env = { ...process.env, DATABASE_HOST: "from-environment" };
  delete env.DATABASE_NAME;
  try {
    const output = execFileSync(
      process.execPath,
      [
        "--import",
        path.resolve("db/runtimeEnv.js"),
        "-e",
        "console.log(JSON.stringify([process.env.NUXT_DATABASE_HOST, process.env.NUXT_DATABASE_NAME]))",
      ],
      { cwd, env, encoding: "utf8" },
    );
    expect(JSON.parse(output).map((value: string) => destr(value))).toEqual(["from-environment", "from-dotenv"]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("the production preload keeps direct NUXT_* values and falls back from an empty SQLITE to USE_SQLITE", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "tir-runtime-env-"));
  const env = { ...process.env, NUXT_DATABASE_HOST: "direct", DATABASE_HOST: "raw", SQLITE: "", USE_SQLITE: "true" };
  delete env.NUXT_USESQLITE;
  try {
    const output = execFileSync(
      process.execPath,
      [
        "--import",
        path.resolve("db/runtimeEnv.js"),
        "-e",
        "console.log(JSON.stringify([process.env.NUXT_DATABASE_HOST, process.env.NUXT_USESQLITE]))",
      ],
      { cwd, env, encoding: "utf8" },
    );
    expect(JSON.parse(output)).toEqual(["direct", "true"]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
