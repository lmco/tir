import { Transform } from "node:stream";

export const MAX_ZIP_ENTRIES = 5000;
export const MAX_EXTRACTED_BYTES = 1024 * 1024 * 1024;

export type ZipBudget = {
  entryCount: number;
  totalBytes: number;
};

export function createZipBudget(): ZipBudget {
  return { entryCount: 0, totalBytes: 0 };
}

export function countZipEntry(budget: ZipBudget, uncompressedSize: number) {
  budget.entryCount++;
  if (budget.entryCount > MAX_ZIP_ENTRIES) {
    throw new Error("ZIP contains too many entries.");
  }
  if (budget.totalBytes + uncompressedSize > MAX_EXTRACTED_BYTES) {
    throw new Error("ZIP exceeds the maximum extracted size.");
  }
}

export function zipSizeLimiter(budget: ZipBudget) {
  return new Transform({
    transform(chunk, _encoding, callback) {
      budget.totalBytes += chunk.length;
      if (budget.totalBytes > MAX_EXTRACTED_BYTES) {
        callback(new Error("ZIP exceeds the maximum extracted size."));
        return;
      }
      callback(null, chunk);
    },
  });
}
