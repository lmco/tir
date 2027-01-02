import * as fs from "fs/promises";
import { CCI_LIST_ALREADY_IMPORTED, importCciList, verifyCciList } from "./cci";
import type { ProgressStreamer } from "./progressBar";

export const BUNDLED_CCI_LIST = "./lib/data/cci/U_CCI_List.xml";

const noProgress: ProgressStreamer = {
  status: () => {},
  progress: () => {},
  saved: () => {},
  error: () => {},
  complete: () => {},
  raw: () => {},
  finish: () => {},
};

export async function importBundledCciList(filePath = BUNDLED_CCI_LIST): Promise<void> {
  const xml = await fs.readFile(filePath);
  if (verifyCciList(xml).error) {
    logger.error({ service: "SCTM", message: `Bundled CCI list ${filePath} is not valid.` });
    return;
  }

  const result = await importCciList(xml.toString("utf-8"), noProgress);
  if (result.success) {
    logger.info({ service: "SCTM", message: "Bundled CCI list imported" });
    return;
  }
  if (result.error === CCI_LIST_ALREADY_IMPORTED) {
    logger.info({ service: "SCTM", message: "Bundled CCI list skipped, already imported" });
    return;
  }
  logger.error({ service: "SCTM", message: `Bundled CCI list not imported: ${result.error}` });
}
