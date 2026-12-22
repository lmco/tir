import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Sequelize } from "sequelize";
import { afterEach, describe, expect, test } from "vitest";

import { createSequelize } from "../../../db/createSequelize.js";

describe("createSequelize", () => {
  let dir: string;
  let sequelize: Sequelize;

  afterEach(async () => {
    await sequelize?.close();
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  test("opens sqlite in WAL mode with a busy timeout", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tir-sqlite-"));
    sequelize = createSequelize(
      { dialect: "sqlite", storage: path.join(dir, "test.sqlite") },
      { logging: false },
    );

    const [journal] = await sequelize.query("PRAGMA journal_mode");
    const [timeout] = await sequelize.query("PRAGMA busy_timeout");

    expect(journal).toEqual([{ journal_mode: "wal" }]);
    expect(timeout).toEqual([{ timeout: 5000 }]);
  });

  test("applies the same pragmas to a transaction's connection", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tir-sqlite-"));
    sequelize = createSequelize(
      { dialect: "sqlite", storage: path.join(dir, "test.sqlite") },
      { logging: false },
    );

    const transaction = await sequelize.transaction();
    const [timeout] = await sequelize.query("PRAGMA busy_timeout", { transaction });
    await transaction.rollback();

    expect(timeout).toEqual([{ timeout: 5000 }]);
  });

  test("starts sqlite transactions as IMMEDIATE", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tir-sqlite-"));
    const statements: string[] = [];
    sequelize = createSequelize(
      { dialect: "sqlite", storage: path.join(dir, "test.sqlite") },
      { logging: (sql: string) => statements.push(sql) },
    );

    const transaction = await sequelize.transaction();
    await transaction.rollback();

    expect(statements.some((sql) => sql.includes("BEGIN IMMEDIATE TRANSACTION"))).toBe(true);
  });

  test("makes concurrent first users wait for the pragmas", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tir-sqlite-"));
    sequelize = createSequelize(
      { dialect: "sqlite", storage: path.join(dir, "test.sqlite") },
      { logging: false },
    );

    const [[journal], [timeout]] = await Promise.all([
      sequelize.query("PRAGMA journal_mode"),
      sequelize.query("PRAGMA busy_timeout"),
    ]);

    expect(journal).toEqual([{ journal_mode: "wal" }]);
    expect(timeout).toEqual([{ timeout: 5000 }]);
  });

  test("retries the pragmas on the next acquisition after a failure", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tir-sqlite-"));
    sequelize = createSequelize(
      { dialect: "sqlite", storage: path.join(dir, "test.sqlite") },
      { logging: false },
    );
    failJournalModePragmaOnce(sequelize);

    await expect(sequelize.query("PRAGMA journal_mode")).rejects.toThrow("pragma failed");
    const [journal] = await sequelize.query("PRAGMA journal_mode");

    expect(journal).toEqual([{ journal_mode: "wal" }]);
  });

  test("closes a transaction's connection when its pragmas fail", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tir-sqlite-"));
    sequelize = createSequelize(
      { dialect: "sqlite", storage: path.join(dir, "test.sqlite") },
      { logging: false },
    );
    await sequelize.query("PRAGMA journal_mode");
    const connections = (sequelize as any).connectionManager.connections;
    failJournalModePragmaOnce(sequelize);

    await expect(sequelize.transaction()).rejects.toThrow("pragma failed");

    expect(Object.keys(connections)).toEqual(["default"]);
    const transaction = await sequelize.transaction();
    const [journal] = await sequelize.query("PRAGMA journal_mode", { transaction });
    await transaction.rollback();
    expect(journal).toEqual([{ journal_mode: "wal" }]);
  });
});

function failJournalModePragmaOnce(sequelize: Sequelize) {
  const manager = (sequelize as any).connectionManager;
  const RealDatabase = manager.lib.Database;
  let failuresLeft = 1;
  class FlakyDatabase extends RealDatabase {
    run(sql: string, ...args: any[]) {
      if (failuresLeft > 0 && String(sql).startsWith("PRAGMA journal_mode")) {
        failuresLeft -= 1;
        const callback = args.at(-1);
        process.nextTick(() => callback(new Error("pragma failed")));
        return this;
      }
      return super.run(sql, ...args);
    }
  }
  manager.lib = { ...manager.lib, Database: FlakyDatabase };
}
