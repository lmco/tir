import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { parseXmlStig } from "../../../server/utils/importStig";

const models = vi.hoisted(() => ({
  Stig: { findOrBuild: vi.fn(), findOne: vi.fn() },
  StigIdent: { findAll: vi.fn() },
  StigLibrary: {},
  StigReference: { findAll: vi.fn() },
  StigResponsibility: { findAll: vi.fn() },
}));

vi.mock("../../../db/models", () => models);

const xml = `<?xml version="1.0" encoding="utf-8"?>
<Benchmark id="Test_STIG"><title>Test</title><Group id="V-1"></Group></Benchmark>`;

describe("parseXmlStig", () => {
  let dir: string;
  let transaction: { commit: ReturnType<typeof vi.fn>; rollback: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tir-stig-"));
    transaction = { commit: vi.fn(), rollback: vi.fn() };
    vi.stubGlobal("sequelize", { transaction: vi.fn().mockResolvedValue(transaction) });
    vi.stubGlobal("logger", { error: vi.fn(), debug: vi.fn(), info: vi.fn() });
    vi.stubGlobal(
      "PerfTimer",
      class {
        globalSummaryPrint() {}
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("rolls the transaction back when the first lookup fails", async () => {
    const xmlPath = path.join(dir, "U_Test_STIG.xml");
    fs.writeFileSync(xmlPath, xml);
    models.Stig.findOrBuild.mockRejectedValue(new Error("SQLITE_BUSY: database is locked"));
    const stigLibrary = { id: 7, addStig: vi.fn() } as any;

    const results = await parseXmlStig(xmlPath, stigLibrary);

    expect(transaction.rollback).toHaveBeenCalledTimes(1);
    expect(transaction.commit).not.toHaveBeenCalled();
    expect(results).toEqual({ newStig: false, newCheckCount: 0, errorCheckCount: 1 });
    expect(stigLibrary.addStig).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(fs.existsSync(path.join(dir, "ErrorLibraryID7", "U_Test_STIG.xml"))).toBe(true);
    });
  });
});
