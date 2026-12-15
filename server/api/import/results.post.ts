import * as fs from "fs";
import * as path from "path";
import { IncomingMessage } from "http";
import { Transform } from "stream";
import { pipeline } from "stream/promises";
import { parseXml, XMLDocument } from "libxmljs";
import formidable from "formidable";
import { DateTime } from "luxon";
import { open } from "yauzl";
import { importChecklist, importChecklistV3 } from "../../utils/checklist";
import { importXccdf } from "../../utils/xccdf";
import { System, Boundary, Boundary_User } from "../../../db/models";
import { ChecklistV3 } from "../../utils/checklist_v3";
import { importNessus, NessusMatch } from "~/server/utils/nessus";

export default defineEventHandler(async (event) => {
  const body = await proccessNodeRequest(event.node.req);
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
        const importedFiles: string[] = [];
        const rejectedChecklists: string[] = [];
        const importSummary = () => [
          ...(importedFiles.length ? [`Previously imported:\n${importedFiles.join("\n")}`] : []),
          ...(rejectedChecklists.length ? [`Rejected:\n${rejectedChecklists.join("\n")}`] : []),
        ];

        for (let i = 0; i < uploadedFiles.length; i++) {
          let filename = uploadedFiles[i].originalFilename;
          let tempDir: string | undefined;
          try {
            tempDir = fs.mkdtempSync(path.join(config.temp_folder, "results-"));
            let fileList: string[];

            const newFileName = path.join(
              tempDir,
              path.basename(uploadedFiles[i].originalFilename),
            );

            fs.renameSync(uploadedFiles[i].filepath, newFileName);

            if (path.extname(newFileName).toLowerCase() === ".zip") {
              fileList = await processZip(newFileName, tempDir);
            } else {
              fileList = [newFileName];
            }

            for (let j = 0; j < fileList.length; j++) {
              filename = path.relative(tempDir, fileList[j]);
              const baseFilename = path.basename(fileList[j]);
              let systemId;

              if (requestedSystemIds.length) {
                systemId = requestedSystemIds[j] ?? requestedSystemIds[0];
              } else if (body.SystemName) {
                systemId = await createOrFindSystem(
                  body.SystemName[i] || body.SystemName[0],
                  boundaryId,
                );
              } else if (path.extname(baseFilename) !== ".nessus") {
                const parentDir = path.dirname(fileList[j]);
                const systemName =
                  parentDir === tempDir
                    ? uploadFolderName(uploadedFiles[i].originalFilename)
                    : path.basename(parentDir);

                if (!systemName) {
                  throw createError({
                    statusCode: 400,
                    statusMessage: `A system is required to import ${baseFilename}.`,
                  });
                }

                systemId = await createOrFindSystem(systemName, boundaryId);
              }

              const fileData = fs.readFileSync(fileList[j], "utf-8");
              const extension = path.extname(baseFilename);

              if (extension === ".xml") {
                if (verifyXccdf(fileData)) {
                  await importXccdf(fileData, systemId);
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

                await importNessus(fileData, nessusMatches[i]);
                await updateSystemLastUpdate(nessusMatches[i].map((match) => match.SystemId));
                importedFiles.push(filename);
              }

              if (extension === ".ckl" || extension === ".cklb") {
                try {
                  const result =
                    extension === ".ckl"
                      ? await importChecklist(fileData, systemId)
                      : await importChecklistV3(JSON.parse(fileData) as ChecklistV3, systemId);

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
                  message: [
                    `An unexpected error occurred while importing ${filename}.`,
                    ...importSummary(),
                    "Some changes may have been saved. Review the system before retrying.",
                  ].join("\n\n"),
                  data: { refreshRequired: true },
                });
              }
            }
          } catch (error) {
            const failure = createError<{ refreshRequired: boolean }>(
              error instanceof Error ? error : { cause: error },
            );
            if (failure.data?.refreshRequired) throw failure;

            failure.message = [
              failure.statusMessage || `An unexpected error occurred while importing ${filename}.`,
              ...importSummary(),
            ].join("\n\n");
            failure.data = {
              refreshRequired: importedFiles.length > 0 || failure.statusCode >= 500,
            };
            throw failure;
          } finally {
            if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
          }
        }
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

const verifyXccdf = (xmlData: string): boolean => {
  const xsdData = fs.readFileSync("./lib/schema/xccdf_1.2.xsd", "utf8");
  let xmlDoc;
  try {
    xmlDoc = parseXml(xmlData);
  } catch (error) {
    throw createError({
      statusCode: 400,
      statusMessage: `Error parsing XML file.`,
    });
  }

  const xsdDoc: XMLDocument = parseXml(xsdData, { baseUrl: "./lib/schema/" });

  try {
    const validationResult = xmlDoc.validate(xsdDoc);

    if (typeof validationResult === "boolean") {
      if (validationResult) {
        console.log("XML is valid according to the XSD.");
        return true;
      } else {
        console.error("XML is invalid according to the XSD:");
        xmlDoc.validationErrors.forEach((error: any) => console.error(error));
      }
    }
  } catch (error) {
    console.error("Error during validation:", error);
    return false;
  }
  return false;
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
            path.extname(entry.fileName) === ".ckl" ||
            path.extname(entry.fileName) === ".cklb" ||
            path.extname(entry.fileName) === ".xml" ||
            path.extname(entry.fileName) === ".nessus"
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

// A folder upload sends each file's relative path as its name, and the folder holding it names the system.
const uploadFolderName = (originalFilename: string): string => {
  const folder = path.posix.basename(path.posix.dirname(originalFilename));
  return folder === "." || folder === ".." ? "" : folder;
};

const createOrFindSystem = async (SystemName: string, BoundaryId: number): Promise<number> => {
  const [system] = await System.findOrBuild({
    where: {
      name: SystemName,
      BoundaryId,
    },
  });

  system.dataValues.lastUpdate = DateTime.now().toISO();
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
      maxFileSize: 350 * 1024 * 1024,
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
