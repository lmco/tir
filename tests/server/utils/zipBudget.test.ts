import { expect, test } from "vitest";
import {
  MAX_EXTRACTED_BYTES,
  MAX_ZIP_ENTRIES,
  countZipEntry,
  createZipBudget,
} from "~/server/utils/zipBudget";

test("rejects a ZIP with more entries than the shared cap", () => {
  const budget = createZipBudget();
  for (let i = 0; i < MAX_ZIP_ENTRIES; i++) countZipEntry(budget, 0);

  expect(() => countZipEntry(budget, 0)).toThrow("ZIP contains too many entries.");
});

test("rejects a ZIP whose declared extracted size exceeds the shared cap", () => {
  const budget = createZipBudget();

  expect(() => countZipEntry(budget, MAX_EXTRACTED_BYTES + 1)).toThrow(
    "ZIP exceeds the maximum extracted size.",
  );
});
