import * as fs from "node:fs";
import * as path from "node:path";
import { analyzeImportFiles } from "../../utils/importAnalysis";
import { downloadTenableScResult, getTenableScResult, TenableScError } from "../../utils/tenableSc";
import {
  isRecordId,
  requireTenableScImportAccess,
  tenableScHttpError,
} from "../../utils/tenableScRoutes";

export default defineEventHandler(async (event) => {
  const body = (await readBody(event)) ?? {};
  const checkResult = await requireTenableScImportAccess(event, body.boundaryId);
  if (!isRecordId(body.scanResultId)) {
    throw createError({ statusCode: 400, statusMessage: "scanResultId required." });
  }
  const boundaryId = String(body.boundaryId);
  const scanResultId = String(body.scanResultId);

  const analysisId = crypto.randomUUID();
  const sessionDir = path.join(useRuntimeConfig().temp_folder, "imports", analysisId);
  const uploadsDir = path.join(sessionDir, "uploads");

  try {
    const scanResult = await getTenableScResult(scanResultId);
    if (!scanResult.downloadable) {
      const importStatus = scanResult.importStatus ? `, import ${scanResult.importStatus}` : "";
      throw new TenableScError(
        "not-downloadable",
        `Scan result ${scanResultId} cannot be downloaded (status ${scanResult.status}${importStatus}).`,
      );
    }

    fs.mkdirSync(uploadsDir, { recursive: true });
    const fileName = nessusFileName(scanResult.name, scanResultId);
    const filePath = path.join(uploadsDir, fileName);
    await downloadTenableScResult(scanResultId, filePath);
    logger.info({
      service: "TenableSc",
      message: `Downloaded scan result ${scanResultId} for boundary ${boundaryId} by user ${checkResult.user.id}`,
    });

    const file = { originalName: fileName, relativePath: fileName, path: filePath, ext: ".nessus" };
    return await analyzeImportFiles({
      analysisId,
      sessionDir,
      boundaryId,
      uploadedByUserId: checkResult.user.id,
      analyzableFiles: [file],
      discoveredFiles: [file],
    });
  } catch (error) {
    fs.rmSync(sessionDir, { recursive: true, force: true });
    throw tenableScHttpError(error);
  }
});

const nessusFileName = (name: string, id: string) => {
  const safe = name
    .replace(/[^\w .()[\]-]+/g, "_")
    .trim()
    .slice(0, 100);
  return `${safe || `scan-result-${id}`}.nessus`;
};
