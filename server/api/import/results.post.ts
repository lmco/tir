import * as fs from "fs";
import * as path from "path";
import { IncomingMessage } from "http";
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

      for (let i = 0; i < uploadedFiles.length; i++) {
        const tempDir = fs.mkdtempSync(path.join(config.temp_folder, "results-"));

        try {
          let fileList: string[];

          const newFileName = path.join(tempDir, path.basename(uploadedFiles[i].originalFilename));

          fs.renameSync(uploadedFiles[i].filepath, newFileName);

          if (path.extname(newFileName).toLowerCase() === ".zip") {
            fileList = await processZip(newFileName, tempDir);
          } else {
            fileList = [newFileName];
          }

          for (let j = 0; j < fileList.length; j++) {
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
                parentDir === tempDir ? path.parse(baseFilename).name : path.basename(parentDir);

              systemId = await createOrFindSystem(systemName, boundaryId);
            }

            const fileData = fs.readFileSync(fileList[j], "utf-8");

            if (path.extname(baseFilename) === ".xml") {
              if (verifyXccdf(fileData)) {
                await importXccdf(fileData, systemId);
              }
            }

            if (path.extname(baseFilename) === ".nessus") {
              if (!nessusMatches[i]?.length) {
                throw createError({
                  statusCode: 400,
                  statusMessage: "Missing Nessus system assignments.",
                });
              }

              await importNessus(fileData, nessusMatches[i]);
            }

            if (path.extname(baseFilename) === ".ckl") {
              await importChecklist(fileData, systemId);
            }

            if (path.extname(baseFilename) === ".cklb") {
              const checklistData: ChecklistV3 = JSON.parse(fileData);
              await importChecklistV3(checklistData, systemId);
            }
          }
        } finally {
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
      }

      return { success: true };
    }
  } else {
    throw createError({
      statusCode: 401,
      statusMessage: "Not a Member of this Boundary",
    });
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

const extractZip = (sourceZip: string, outputDirectory: string): Promise<string[]> => {
  return new Promise((resolve, reject) => {
    const fileList: string[] = [];

    open(sourceZip, { lazyEntries: true }, (err, zipfile) => {
      if (err) {
        reject(err);
        return;
      }

      zipfile.on("entry", (entry) => {
        if (
          path.extname(entry.fileName) === ".ckl" ||
          path.extname(entry.fileName) === ".cklb" ||
          path.extname(entry.fileName) === ".xml" ||
          path.extname(entry.fileName) === ".nessus"
        ) {
          const entryPath = path.resolve(outputDirectory, entry.fileName);

          if (!entryPath.startsWith(path.resolve(outputDirectory) + path.sep)) {
            reject(new Error("Invalid ZIP entry path"));
            zipfile.close();
            return;
          }

          fs.mkdirSync(path.dirname(entryPath), { recursive: true });
          zipfile.openReadStream(entry, (err, readStream) => {
            if (err) {
              reject(err);
            } else {
              const writeStream = fs.createWriteStream(entryPath);
              readStream.on("error", reject);
              writeStream.on("error", reject);

              writeStream.on("finish", () => {
                fileList.push(entryPath);
                zipfile.readEntry();
              });

              readStream.pipe(writeStream);
            }
          });
        } else {
          zipfile.readEntry();
        }
      });

      zipfile.on("end", () => {
        fs.unlinkSync(sourceZip);
        resolve(fileList);
      });

      zipfile.on("error", (err) => {
        reject(err);
      });

      zipfile.readEntry(); // Read first entry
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
