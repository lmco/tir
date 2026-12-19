import * as fs from "fs";
import * as path from "path";
import { IncomingMessage } from "http";
import { pipeline } from "stream/promises";
import { Transform } from "stream";
import formidable, { errors as formidableErrors } from "formidable";
import * as yauzl from "yauzl";
import { analyzeImportFiles } from "../../utils/importAnalysis";

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig();
  const analysisId = crypto.randomUUID();
  await userCheck(event);
  const importsRoot = path.join(config.temp_folder, "imports");
  cleanupOldImports(importsRoot, 6);

  const sessionDir = path.join(importsRoot, analysisId);
  const uploadsDir = path.join(sessionDir, "uploads");
  const extractedDir = path.join(sessionDir, "extracted");

  const zipBudget = {
    entryCount: 0,
    totalBytes: 0,
  };

  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.mkdirSync(extractedDir, { recursive: true });

  try {
    const body = await processNodeRequest(event.node.req, uploadsDir).catch((error) => {
      throw uploadError(error);
    });

    const boundaryId = Array.isArray(body.BoundaryId) ? body.BoundaryId[0] : body.BoundaryId;
    if (!body.BoundaryId) {
      throw createError({
        statusCode: 400,
        statusMessage: "BoundaryId required.",
      });
    }
    if (!body.files || body.files.length === 0) {
      throw createError({
        statusCode: 400,
        statusMessage: "No files uploaded.",
      });
    }
    const checkResult = await userCheck(event, undefined, boundaryId, undefined);
    if (!checkResult.BoundaryRoleId) {
      throw createError({
        statusCode: 403,
        statusMessage: "You do not have access to this Boundary.",
      });
    }
    if (checkResult.BoundaryRoleId === 4) {
      throw createError({
        statusCode: 403,
        statusMessage: "Reviewers are unable to edit Boundaries",
      });
    }

    const analyzableFiles: Array<{
      originalName: string;
      relativePath: string;
      path: string;
      ext: string;
      archivePath?: string;
    }> = [];

    const discoveredFiles: {
      originalName: string;
      relativePath: string;
      path: string;
      ext: string;
    }[] = [];

    const relativePaths = Array.isArray(body.relativePaths)
      ? body.relativePaths
      : body.relativePaths
        ? [body.relativePaths]
        : [];


    const uploadedFiles = body.files;
    const supportedExtensions = new Set([".xml", ".cklb", ".ckl", ".nessus", ".zip"]);

    for (let i = 0; i < uploadedFiles.length; i++) {
      const uploadedFile = uploadedFiles[i];
      const fileName = path.basename(uploadedFile.originalFilename);
      const ext = path.extname(fileName).toLowerCase();

      const relativePath = relativePaths[i] ?? fileName;
      if (
        typeof relativePath !== "string" ||
        path.isAbsolute(relativePath) ||
        path.win32.isAbsolute(relativePath) ||
        relativePath.split(/[\\/]/).includes("..")
      ) {
        throw createError({
          statusCode: 400,
          statusMessage: "Invalid upload path.",
        });
      }

      const savedPath = safeJoin(uploadsDir, relativePath.replace(/\\/g, "/"));

      fs.mkdirSync(path.dirname(savedPath), { recursive: true });
      if (fs.existsSync(savedPath)) {
        throw createError({
          statusCode: 400,
          statusMessage: `Duplicate upload path: ${relativePath}`,
        });
      }
      fs.renameSync(uploadedFile.filepath, savedPath);
      discoveredFiles.push({
        originalName: fileName,
        relativePath,
        path: savedPath,
        ext,
      });
      if (ext === ".zip") {
        const zipDir = path.join(extractedDir, `zip-${i}`);
        const extractedFiles = await extractFilesFromZip(savedPath, zipDir, zipBudget);

        discoveredFiles.push(...extractedFiles);

        analyzableFiles.push(
          ...extractedFiles
            .filter((file) => supportedExtensions.has(file.ext))
            .map((file) => ({ ...file, archivePath: relativePath.replace(/\\/g, "/") })),
        );
        continue;
      }

      if (!supportedExtensions.has(ext)) {
        continue;
      }

      analyzableFiles.push({
        originalName: fileName,
        relativePath,
        path: savedPath,
        ext,
      });
    }

    if (analyzableFiles.length === 0) {
      throw createError({
        statusCode: 400,
        statusMessage:
          "No supported import files found. Supported types: .ckl, .cklb, .xml, .nessus, .zip.",
      });
    }

    return await analyzeImportFiles({
      analysisId,
      sessionDir,
      boundaryId,
      uploadedByUserId: checkResult.user.id,
      analyzableFiles,
      discoveredFiles,
    });
  } catch (err) {
    fs.rmSync(sessionDir, { recursive: true, force: true });
    throw err;
  }
});

const cleanupOldImports = (importsRoot: string, maxAgeHours = 6) => {
  if (!fs.existsSync(importsRoot)) {
    return;
  }

  const now = Date.now();
  const maxAgeMs = maxAgeHours * 60 * 60 * 1000;

  for (const entry of fs.readdirSync(importsRoot)) {
    const fullPath = path.join(importsRoot, entry);

    try {
      const stats = fs.statSync(fullPath);
      if (!stats.isDirectory()) {
        continue;
      }

      if (now - stats.mtimeMs <= maxAgeMs) {
        continue;
      }

      const commitPath = path.join(fullPath, ".committing");

      if (fs.existsSync(commitPath)) {
        const commitStats = fs.statSync(commitPath);

        if (now - commitStats.mtimeMs <= maxAgeMs) {
          continue;
        }
      }

      fs.rmSync(fullPath, { recursive: true, force: true });
    } catch (error) {
      logger.error(`Failed to clean up import session ${entry}: ${error}`);
    }
  }
};

const openZip = (zipPath: string): Promise<yauzl.ZipFile> =>
  new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        reject(err);
        return;
      }
      resolve(zipfile);
    });
  });

const safeJoin = (baseDir: string, entryName: string): string => {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(baseDir, entryName);

  if (!resolvedTarget.startsWith(resolvedBase + path.sep) && resolvedTarget !== resolvedBase) {
    throw new Error(`Unsafe zip entry path: ${entryName}`);
  }
  return resolvedTarget;
};

const MAX_ZIP_ENTRIES = 5000;
const MAX_EXTRACTED_BYTES = 1024 * 1024 * 1024; // 1 GB

const extractFilesFromZip = async (
  sourceZip: string,
  outputDirectory: string,
  zipBudget: { entryCount: number; totalBytes: number },
): Promise<{ path: string; relativePath: string; originalName: string; ext: string }[]> => {
  const extractedFiles: {
    path: string;
    relativePath: string;
    originalName: string;
    ext: string;
  }[] = [];
  const extractedPaths = new Set<string>();
  const supportedExtensions = new Set([".ckl", ".cklb", ".xml", ".nessus"]);
  const zip = await openZip(sourceZip);
  try {
    await new Promise<void>((resolve, reject) => {
      zip.on("entry", (entry) => {
        try {
          zipBudget.entryCount++;

          if (zipBudget.entryCount > MAX_ZIP_ENTRIES) {
            throw new Error("ZIP contains too many entries.");
          }

          if (entry.fileName.endsWith("/")) {
            zip.readEntry();
            return;
          }

          const ext = path.extname(entry.fileName).toLowerCase();
          const isLog = path.basename(entry.fileName).toLowerCase() === "evaluate-stig.log";

          if (!supportedExtensions.has(ext) && !isLog) {
            zip.readEntry();
            return;
          }

          const safeEntryName = entry.fileName.replace(/^[/\\]+/, "");
          const destination = safeJoin(outputDirectory, safeEntryName);

          if (extractedPaths.has(destination)) {
            throw new Error(`Duplicate ZIP entry: ${entry.fileName}`);
          }

          extractedPaths.add(destination);

          if (zipBudget.totalBytes + entry.uncompressedSize > MAX_EXTRACTED_BYTES) {
            throw new Error("ZIP exceeds the maximum extracted size.");
          }

          fs.mkdirSync(path.dirname(destination), { recursive: true });

          zip.openReadStream(entry, (err, readStream) => {
            if (err || !readStream) {
              reject(err ?? new Error("Unable to read ZIP entry"));
              return;
            }

            const sizeLimiter = new Transform({
              transform(chunk, encoding, callback) {
                zipBudget.totalBytes += chunk.length;

                if (zipBudget.totalBytes > MAX_EXTRACTED_BYTES) {
                  callback(new Error("ZIP exceeds the maximum extracted size."));
                } else {
                  callback(null, chunk);
                }
              },
            });

            pipeline(readStream, sizeLimiter, fs.createWriteStream(destination))
              .then(() => {
                extractedFiles.push({
                  path: destination,
                  relativePath: safeEntryName,
                  originalName: path.basename(entry.fileName),
                  ext,
                });

                zip.readEntry();
              })
              .catch(reject);
          });
        } catch (error) {
          reject(error);
        }
      });

      zip.on("end", resolve);
      zip.on("error", reject);
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
  return extractedFiles;
};

const MAX_UPLOAD_BYTES = 350 * 1024 * 1024;

const uploadError = (error: { code?: number }) => {
  switch (error.code) {
    case formidableErrors.noEmptyFiles:
      return createError({
        statusCode: 400,
        statusMessage: "The upload contains an empty file. Remove it and try again.",
      });
    case formidableErrors.maxFieldsExceeded:
      return createError({
        statusCode: 413,
        statusMessage: "Too many files in one import. Import fewer files at a time.",
      });
    case formidableErrors.biggerThanMaxFileSize:
    case formidableErrors.biggerThanTotalMaxFileSize:
      return createError({
        statusCode: 413,
        statusMessage: `The upload is larger than the ${MAX_UPLOAD_BYTES / 1024 / 1024} MB limit.`,
      });
    default:
      return error;
  }
};

/**
 * @param {import('http').IncomingMessage} req
 */
function processNodeRequest(req: IncomingMessage, uploadDir: string,): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    /** @see https://github.com/node-formidable/formidable/ */
    const form = formidable({
      multiples: true,
      maxFileSize: MAX_UPLOAD_BYTES,
      uploadDir,
    });

    form.parse(req, (error, fields: Record<string, any>, files: Record<string, any>) => {
      if (error) {
        reject(error);
        return;
      }

      resolve({ ...fields, ...files });
    });
  });
}
