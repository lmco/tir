import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { importBundledCciList } from "~/server/utils/bundledCciList";
import { CCI_LIST_ALREADY_IMPORTED } from "~/server/utils/cci";

const { importCciList } = vi.hoisted(() => ({ importCciList: vi.fn() }));

vi.mock("../../../db/models", () => ({}));
vi.mock("~/server/utils/cci", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/server/utils/cci")>()),
  importCciList,
}));

const info = vi.fn();
const error = vi.fn();
let folder: string;

beforeEach(() => {
  vi.stubGlobal("logger", { info, error });
  folder = mkdtempSync(path.join(tmpdir(), "bundled-cci-"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

test("the bundled DISA CCI list passes the schema and is handed to the import", async () => {
  importCciList.mockResolvedValue({ success: true });

  await importBundledCciList();

  expect(error).not.toHaveBeenCalled();
  const [xml] = importCciList.mock.calls[0];
  expect(xml).toContain('<cci_item id="CCI-000001">');
  expect(info).toHaveBeenCalledWith({ service: "SCTM", message: "Bundled CCI list imported" });
});

test("a list the instance already has is skipped without an error", async () => {
  importCciList.mockResolvedValue({ success: false, error: CCI_LIST_ALREADY_IMPORTED });

  await importBundledCciList();

  expect(error).not.toHaveBeenCalled();
  expect(info).toHaveBeenCalledWith({
    service: "SCTM",
    message: "Bundled CCI list skipped, already imported",
  });
});

test("a failed import is logged as an error", async () => {
  importCciList.mockResolvedValue({ success: false, error: "CCI Import failed. disk full" });

  await importBundledCciList();

  expect(info).not.toHaveBeenCalled();
  expect(error).toHaveBeenCalledWith({
    service: "SCTM",
    message: "Bundled CCI list not imported: CCI Import failed. disk full",
  });
});

test("a file that fails the schema is not imported", async () => {
  const invalid = path.join(folder, "cci.xml");
  writeFileSync(invalid, '<cci_list xmlns="http://iase.disa.mil/cci"><metadata/></cci_list>');

  await importBundledCciList(invalid);

  expect(importCciList).not.toHaveBeenCalled();
  expect(error).toHaveBeenCalledWith(
    expect.objectContaining({ message: `Bundled CCI list ${invalid} is not valid.` }),
  );
});
