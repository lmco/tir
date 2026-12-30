import * as fs from "fs";
import * as path from "path";
import { IncomingMessage } from "http";
import { Transform } from "stream";
import { pipeline } from "stream/promises";
import formidable from "formidable";
import { DateTime } from "luxon";
import { open } from "yauzl";
import { MalformedXmlError, validateXml, XmlTooLargeError } from "../../utils/validateXml";
import { importChecklist, importChecklistV3 } from "../../utils/checklist";
import { logCklSchemaFindings } from "../../utils/cklSchema";
import { currentResultFilter, isEvaluateStigLog, systemFolder } from "../../utils/importLayout";
import { MAX_UPLOAD_BYTES, uploadError } from "../../utils/uploadError";
import { importXccdf } from "../../utils/xccdf";
import { System, Boundary, Boundary_User } from "../../../db/models";
import { ChecklistV3 } from "../../utils/checklist_v3";
import { importNessus, NessusMatch } from "~/server/utils/nessus";

export default defineEventHandler(async (event) => {
  const body = await proccessNodeRequest(event.node.req).catch((error) => {
    throw uploadError(error);
  });
  try {
    if (!body.BoundaryId) {
      throw createError({
        statusCode: 401,
        statusMessage: "Assign system to import.",
      });
    }
    const checkResult = await userCheck(event, undefined, body.BoundaryId[0], undefined);

    if (checkResult.BoundaryRoleId) {
      if (checkResult.BoundaryRoleId === 4) {
        throw createError({
          statusCode: 401,
          statusMessage: "Reviewers are unable to edit Boundaries",
        });
      } else {
        const config = useRuntimeConfig();

        console.log("Starting Upload");

        const boundaryId = Number(body.BoundaryId[0]);

        const boundarySystems = await System.findAll({
          where: { BoundaryId: boundaryId },
          attributes: ["id"],
        });

        const validSystemIds = new Set(boundarySystems.map((system) => system.id));

        const validateSystemId = (value: unknown): number => {
          const id = Number(value);

          if (!Number.isSafeInteger(id) || !validSystemIds.has(id)) {
            throw createError({
              statusCode: 403,
              statusMessage: "System does not belong to this Boundary.",
            });
          }

          return id;
        };

        const updateSystemLastUpdate = async (systemIds: number[]) => {
          if (!systemIds.length) return;

          await System.update(
            { lastUpdate: new Date().toISOString() },
            {
              where: {
                id: [...new Set(systemIds)],
                BoundaryId: boundaryId,
              },
            },
          );
        };

        const requestedSystemIds = (body.SystemId ?? []).map(validateSystemId);

        const nessusMatches = (body.systemsMatchArray ?? []).map((raw: string) => {
          let matches: NessusMatch[];

          try {
            matches = JSON.parse(raw);
          } catch {
            throw createError({
              statusCode: 400,
              statusMessage: "Invalid Nessus system assignments.",
            });
          }

          if (!Array.isArray(matches)) {
            throw createError({
              statusCode: 400,
              statusMessage: "Invalid Nessus system assignments.",
            });
          }

          return matches.map((match) => ({
            ...match,
            SystemId: validateSystemId(match.SystemId),
          }));
        });

        const uploadedFiles = body.files;
        const uploadPaths: string[] = uploadedFiles.map(
          (file: { originalFilename: string }) => file.originalFilename,
        );
        const namesSystemsFromFolders = !requestedSystemIds.length && !body.SystemName;
        const isCurrentUploadedResult = currentResultFilter(uploadPaths);
        const deferredFailures: ((afterAllFiles: boolean) => Error)[] = [];
        let deferredFailureMayHaveSaved = false;
        let resultFileCount = 0;
        const importedFiles: string[] = [];
        const rejectedChecklists: string[] = [];
        const importSummary = (importedLabel = "Previously imported") => [
          ...(importedFiles.length ? [`${importedLabel}:\n${importedFiles.join("\n")}`] : []),
          ...(rejectedChecklists.length ? [`Rejected:\n${rejectedChecklists.join("\n")}`] : []),
        ];

        for (let i = 0; i < uploadedFiles.length; i++) {
          let filename = uploadPaths[i];
          let tempDir: string | undefined;
          try {
            const uploadDir = fs.mkdtempSync(path.join(config.temp_folder, "results-"));
            tempDir = uploadDir;

            const newFileName = path.join(uploadDir, path.basename(uploadPaths[i]));
            const isZip = path.extname(newFileName).toLowerCase() === ".zip";

            fs.renameSync(uploadedFiles[i].filepath, newFileName);

            const savedFiles = isZip ? await processZip(newFileName, uploadDir) : [newFileName];
            const resultFiles = savedFiles
              .filter((file) => !isEvaluateStigLog(file))
              .map((file) => ({
                path: file,
                relativePath: isZip ? path.relative(uploadDir, file) : uploadPaths[i],
              }));
            const isCurrentResult = isZip
              ? currentResultFilter(savedFiles.map((file) => path.relative(uploadDir, file)))
              : isCurrentUploadedResult;
            const fileList = namesSystemsFromFolders
              ? resultFiles.filter((file) => isCurrentResult(file.relativePath))
              : resultFiles;
            resultFileCount += fileList.length;

            for (let j = 0; j < fileList.length; j++) {
              filename = fileList[j].relativePath;
              const baseFilename = path.basename(fileList[j].path);
              const extension = path.extname(baseFilename).toLowerCase();
              let systemId;

              if (requestedSystemIds.length) {
                systemId = requestedSystemIds[j] ?? requestedSystemIds[0];
              } else if (body.SystemName) {
                systemId = await createOrFindSystem(
                  body.SystemName[i] || body.SystemName[0],
                  boundaryId,
                );
              } else if (extension !== ".nessus") {
                const systemName =
                  systemFolder(fileList[j].relativePath).name ??
                  (isZip ? path.basename(newFileName, path.extname(newFileName)) : undefined);

                if (!systemName) {
                  throw createError({
                    statusCode: 400,
                    statusMessage: `A system is required to import ${baseFilename}.`,
                  });
                }

                systemId = await createOrFindSystem(systemName, boundaryId);
              }

              const fileBuffer = fs.readFileSync(fileList[j].path);

              if (extension === ".xml") {
                if (verifyXccdf(fileBuffer, baseFilename)) {
                  await importXccdf(fileBuffer.toString("utf-8"), systemId);
                  await updateSystemLastUpdate([systemId]);
                  importedFiles.push(filename);
                }
              }

              if (extension === ".nessus") {
                if (!nessusMatches[i]?.length) {
                  throw createError({
                    statusCode: 400,
                    statusMessage: "Missing Nessus system assignments.",
                  });
                }

                await importNessus(fileBuffer.toString("utf-8"), nessusMatches[i]);
                await updateSystemLastUpdate(nessusMatches[i].map((match) => match.SystemId));
                importedFiles.push(filename);
              }

              if (extension === ".ckl" || extension === ".cklb") {
                try {
                  if (extension === ".ckl") {
                    logCklSchemaFindings(fileBuffer, baseFilename);
                  }

                  const checklistText = fileBuffer.toString("utf-8");
                  const cklbJson = extension === ".cklb" ? parseJson(checklistText) : undefined;

                  if (extension === ".cklb" && !cklbJson) {
                    rejectedChecklists.push(`${filename}: The file is not valid JSON.`);
                    continue;
                  }

                  const result = cklbJson
                    ? await importChecklistV3(cklbJson.value as ChecklistV3, systemId)
                    : await importChecklist(checklistText, systemId);

                  if (!result.error) {
                    importedFiles.push(filename);
                    continue;
                  }

                  if (result.reason) {
                    rejectedChecklists.push(`${filename}: ${result.reason}`);
                    continue;
                  }
                } catch (error) {
                  logger.error(error);
                }

                throw createError({
                  statusCode: 500,
                  statusMessage: "Checklist import failed",
                  data: { refreshRequired: true },
                });
              }
            }
          } catch (error) {
            const failure = createError<{ refreshRequired: boolean }>(
              error instanceof Error ? error : { cause: error },
            );
            const mayHaveSaved = failure.data?.refreshRequired === true;
            const lead =
              mayHaveSaved || !failure.statusMessage
                ? `An unexpected error occurred while importing ${filename}.`
                : failure.statusMessage;
            const withImportSummary = (afterAllFiles = false) => {
              const changesMayBeSaved =
                mayHaveSaved || (afterAllFiles && deferredFailureMayHaveSaved);
              failure.message = [
                lead,
                ...importSummary(afterAllFiles ? "Imported" : "Previously imported"),
                ...(changesMayBeSaved
                  ? ["Some changes may have been saved. Review the system before retrying."]
                  : []),
              ].join("\n\n");
              failure.data = {
                refreshRequired:
                  changesMayBeSaved || importedFiles.length > 0 || failure.statusCode >= 500,
              };
              return failure;
            };
            if (!namesSystemsFromFolders) throw withImportSummary();
            deferredFailureMayHaveSaved ||= mayHaveSaved;

            logger.error({
              service: "ResultImport",
              message: `Unable to import ${uploadPaths[i]}: ${failure.statusMessage || error}`,
            });
            deferredFailures.push(withImportSummary);
          } finally {
            if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
          }
        }

        if (deferredFailures.length) throw deferredFailures[0](true);
        if (rejectedChecklists.length) {
          const rejected = rejectedChecklists.join("\n");
          const partial = importedFiles.length > 0;

          throw createError({
            statusCode: 415,
            statusMessage: partial
              ? "Checklist import partially completed"
              : "Checklist import failed",
            message: partial
              ? `Imported:\n${importedFiles.join("\n")}\n\nRejected:\n${rejected}`
              : rejected,
            data: { refreshRequired: partial },
          });
        }
        if (namesSystemsFromFolders && resultFileCount === 0) {
          throw createError({
            statusCode: 400,
            statusMessage: "No result files found in the upload.",
          });
        }

        return { success: true };
      }
    } else {
      throw createError({
        statusCode: 401,
        statusMessage: "Not a Member of this Boundary",
      });
    }
  } finally {
    for (const file of body.files ?? []) {
      try {
        await fs.promises.rm(file.filepath, { force: true });
      } catch (error) {
        logger.error(error);
      }
    }
  }
});

const parseJson = (text: string): { value: unknown } | undefined => {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
};

const verifyXccdf = (xmlData: Buffer, fileName: string): boolean => {
  try {
    const { valid, errors } = validateXml(xmlData, "xccdf_1.2.xsd");
    if (!valid) {
      console.error("XML is invalid according to the XSD:");
      errors.forEach((error) => console.error(error));
    }
    return valid;
  } catch (error) {
    if (error instanceof XmlTooLargeError) {
      console.error(error.message);
      throw createError({ statusCode: 413, statusMessage: error.message });
    }
    if (error instanceof MalformedXmlError) {
      throw createError({
        statusCode: 400,
        statusMessage: `Error parsing XML file.`,
      });
    }
    logger.error({
      service: "SchemaValidation",
      message: `Unable to validate ${fileName}: ${error}`,
    });
    return false;
  }
};
const processZip = async (zipFile: string, outputPath: string): Promise<string[]> => {
  if (!fs.existsSync(outputPath)) {
    fs.mkdirSync(outputPath, { recursive: true });
  }

  try {
    const fileList = await extractZip(zipFile, outputPath);
    console.log("Extracted files:", fileList);
    return fileList;
  } catch (err) {
    console.error(err);
    throw err;
  }
};

const RESULT_EXTENSIONS = new Set([".ckl", ".cklb", ".xml", ".nessus"]);
const MAX_ZIP_ENTRIES = 5000;
const MAX_EXTRACTED_BYTES = 1024 * 1024 * 1024;

const extractZip = (sourceZip: string, outputDirectory: string): Promise<string[]> => {
  return new Promise((resolve, reject) => {
    const fileList: string[] = [];
    let entryCount = 0;
    let declaredBytes = 0;
    let extractedBytes = 0;
    let failed = false;

    open(sourceZip, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        reject(err ?? new Error("Unable to open ZIP file."));
        return;
      }

      const fail = (error: Error) => {
        if (failed) return;
        failed = true;
        reject(error);
        zipfile.close();
      };

      zipfile.on("entry", (entry) => {
        try {
          entryCount++;

          if (entryCount > MAX_ZIP_ENTRIES) {
            fail(new Error("ZIP contains too many entries."));
            return;
          }

          if (
            RESULT_EXTENSIONS.has(path.extname(entry.fileName).toLowerCase()) ||
            isEvaluateStigLog(entry.fileName)
          ) {
            declaredBytes += entry.uncompressedSize;

            if (declaredBytes > MAX_EXTRACTED_BYTES) {
              fail(new Error("ZIP exceeds the maximum extracted size."));
              return;
            }

            const entryPath = path.resolve(outputDirectory, entry.fileName);

            if (!entryPath.startsWith(path.resolve(outputDirectory) + path.sep)) {
              fail(new Error("Invalid ZIP entry path"));
              return;
            }

            fs.mkdirSync(path.dirname(entryPath), { recursive: true });

            zipfile.openReadStream(entry, (err, readStream) => {
              if (err || !readStream) {
                fail(err ?? new Error("Unable to read ZIP entry."));
                return;
              }

              if (failed) {
                readStream.destroy();
                return;
              }

              const sizeLimiter = new Transform({
                transform(chunk, encoding, callback) {
                  extractedBytes += chunk.length;

                  if (extractedBytes > MAX_EXTRACTED_BYTES) {
                    callback(new Error("ZIP exceeds the maximum extracted size."));
                  } else {
                    callback(null, chunk);
                  }
                },
              });

              pipeline(readStream, sizeLimiter, fs.createWriteStream(entryPath))
                .then(() => {
                  if (failed) return;
                  fileList.push(entryPath);
                  zipfile.readEntry();
                })
                .catch(fail);
            });
          } else {
            zipfile.readEntry();
          }
        } catch (error) {
          fail(error as Error);
        }
      });

      zipfile.on("end", () => {
        if (failed) return;

        try {
          fs.unlinkSync(sourceZip);
          resolve(fileList);
        } catch (error) {
          fail(error as Error);
        }
      });

      zipfile.on("error", fail);

      zipfile.readEntry();
    });
  });
};

const createOrFindSystem = async (SystemName: string, BoundaryId: number): Promise<number> => {
  const [system] = await System.findOrBuild({
    where: {
      name: SystemName,
      BoundaryId,
    },
  });

  system.set("lastUpdate", DateTime.now().toISO());
  await system.save();

  return system.dataValues.id;
};

/**
 * @param {import('http').IncomingMessage} req
 */
function proccessNodeRequest(req: IncomingMessage): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    /** @see https://github.com/node-formidable/formidable/ */
    const form = formidable({
      multiples: true,
      maxFileSize: MAX_UPLOAD_BYTES,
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
