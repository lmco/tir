import * as fs from "fs";
import * as path from "path";
import { System } from "../../db/models";
import { MAX_IMPORT_FILE_BYTES } from "./constants";
import { processNessus } from "~/utils/nessus";
import { processChecklist } from "~/utils/checklist";
import { processChecklistV3 } from "~/utils/checklistV3";

export type ImportFile = {
  originalName: string;
  relativePath: string;
  path: string;
  ext: string;
  archivePath?: string;
};

export type ImportAnalysisInput = {
  analysisId: string;
  sessionDir: string;
  boundaryId: string | number;
  uploadedByUserId: number;
  analyzableFiles: ImportFile[];
  discoveredFiles: ImportFile[];
};

export async function analyzeImportFiles({
  analysisId,
  sessionDir,
  boundaryId,
  uploadedByUserId,
  analyzableFiles,
  discoveredFiles,
}: ImportAnalysisInput) {
  const systemList = await System.findAll({ where: { BoundaryId: boundaryId } });
  const autoMatched: any[] = [];
  const inputGroups = new Map<string, { folder: string; files: any[] }>();
  const addInput = (key: string, folder: string, item: any) => {
    const group = inputGroups.get(key);
    if (group) {
      group.files.push(item);
    } else {
      inputGroups.set(key, { folder, files: [item] });
    }
  };
  const notCredentialed: any[] = [];

  const isEStigImport = discoveredFiles.some((file) => isEvaluateStigLog(file.relativePath));
  const normalizedFiles = (
    isEStigImport
      ? analyzableFiles.filter(
          (file) =>
            isChecklistPath(file.relativePath) && !isInsidePreviousFolder(file.relativePath),
        )
      : analyzableFiles
  ).map((file) => ({
    ...file,
    fileId: crypto.randomUUID(),
  }));

  for (const file of normalizedFiles) {
    const fd = fs.openSync(file.path, "r");

    let content: string;

    try {
      if (fs.fstatSync(fd).size > MAX_IMPORT_FILE_BYTES) {
        throw createError({
          statusCode: 413,
          statusMessage: `File too large to analyze: ${file.originalName}`,
        });
      }

      content = file.ext === ".xml" ? "" : fs.readFileSync(fd, "utf-8");
    } finally {
      fs.closeSync(fd);
    }

    const { folder: sourceName, logicalPath } = getSourceFolder(
      file.relativePath,
      file.originalName,
    );
    const folderKey = JSON.stringify(["folder", file.archivePath, logicalPath]);
    if (file.ext === ".nessus") {
      const nessusResult = await processNessus(content, systemList);

      for (const host of nessusResult.hostArray) {
        if (host.systemMatch) {
          autoMatched.push({
            type: "nessus",
            fileId: file.fileId,
            fileName: file.originalName,
            systemId: host.systemId,
            hostName: host.name,
          });
        } else if (host.credentialed === "true") {
          const nessusFolder = `${file.originalName} - Nessus`;
          addInput(JSON.stringify(["nessus", file.fileId]), nessusFolder, {
            ...host,
            fileId: file.fileId,
            fileName: file.originalName,
            itemType: "nessus",
          });
        } else if (host.credentialed === "false") {
          const existing = notCredentialed.find((item) => item.file === sourceName);
          if (existing) {
            existing.name.push(host.name);
          } else {
            notCredentialed.push({
              file: sourceName,
              name: [host.name],
            });
          }
        }
      }
    } else if (file.ext === ".ckl") {
      const checklistResult = await processChecklist(content, systemList);
      if (checklistResult.systemMatch && checklistResult.systemId) {
        autoMatched.push({
          type: "ckl",
          fileId: file.fileId,
          fileName: file.originalName,
          systemId: checklistResult.systemId,
          systemName: checklistResult.systemName,
        });
      } else {
        const cklItem = {
          name: file.originalName,
          fileId: file.fileId,
          itemType: "ckl",
        };

        addInput(folderKey, sourceName, cklItem);
      }
    } else if (file.ext === ".cklb") {
      const checklistResult = await processChecklistV3(content, systemList);
      if (checklistResult.systemMatch && checklistResult.systemId) {
        autoMatched.push({
          type: "cklb",
          fileId: file.fileId,
          fileName: file.originalName,
          systemId: checklistResult.systemId,
          systemName: checklistResult.systemName,
        });
      } else {
        const cklItem = {
          name: file.originalName,
          fileId: file.fileId,
          itemType: "cklb",
        };

        addInput(folderKey, sourceName, cklItem);
      }
    } else if (file.ext === ".xml") {
      addInput(folderKey, sourceName, {
        name: file.originalName,
        fileId: file.fileId,
        itemType: "xml",
      });
    }
  }
  const needsInput = [...inputGroups.values()];
  const analysis = {
    analysisId,
    boundaryId,
    createdAt: new Date().toISOString(),
    analyzableFiles: normalizedFiles,
    autoMatched,
    needsInput,
    notCredentialed,
    uploadedByUserId,
  };

  fs.writeFileSync(
    path.join(sessionDir, "analysis.json"),
    JSON.stringify(analysis, null, 2),
    "utf8",
  );

  return {
    analysisId,
    filesDiscovered: normalizedFiles.length,
    autoMatched,
    needsInput,
    notCredentialed,
    hasAutoImports: autoMatched.length > 0,
    hasNeedsInput: needsInput.length > 0,
    hasNotCredentialed: notCredentialed.length > 0,
  };
}

const getSourceFolder = (relativePath: string, originalName: string) => {
  const parts = relativePath.split(/[\\/]/).filter((part) => part && part !== ".");
  const checklistIndex = parts.findIndex((part) => part.toLowerCase() === "checklist");

  // Keep the existing logical system folder for Evaluate-STIG and folder uploads.
  const folderIndex = checklistIndex > 0 ? checklistIndex - 1 : parts.length >= 3 ? 1 : 0;
  return {
    folder: parts.length <= 1 ? originalName : parts[folderIndex],
    logicalPath: parts.slice(0, folderIndex + 1).join("/") || originalName,
  };
};

const isEvaluateStigLog = (relativePath: string): boolean => {
  return path.basename(relativePath).toLowerCase() === "evaluate-stig.log";
};

const isChecklistPath = (relativePath: string): boolean => {
  return relativePath.split(/[\\/]/).some((part) => part.toLowerCase() === "checklist");
};

const isInsidePreviousFolder = (relativePath: string): boolean => {
  return relativePath.split(/[\\/]/).some((part) => part.toLowerCase() === "previous");
};
