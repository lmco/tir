import * as fs from "fs/promises";
import * as path from "path";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { parseStringPromise } from "xml2js";
import { buildCklString, getSI_DataByName } from "../../utils/checklist";
import { Boundary, Boundary_User, System } from "~/db/models";
import { zipDirectoryContents } from "~/server/utils/zip";

const safeName = (name: string, fallback: string) =>
  String(name || fallback)
    .replace(/[\\/:\x00-\x1f\x7f]/g, "_")
    .replace(/\.\./g, "_");

const uniqueFileName = (used: Set<string>, name: string) => {
  let fileName = name;
  let suffix = 2;
  while (used.has(fileName)) {
    fileName = `${name}-${suffix}`;
    suffix++;
  }
  used.add(fileName);
  return fileName;
};

export default defineEventHandler(async (event) => {
  const query = getQuery(event);
  const groupValue = query.groupValue === "host" ? "host" : "system";
  if (!query.BoundaryId) {
    throw createError({
      statusCode: 400,
      statusMessage: `BoundaryId required.`,
    });
  }
  const checkResult = await userCheck(event, undefined, query.BoundaryId?.toString(), undefined);

  const ignoreOverrides = query.IgnoreOverrides === "true";

  let singleStigPerCkl = false;

  if (query.SingleStigPerCkl === "true") {
    singleStigPerCkl = true;
  }

  const BoundaryId = parseInt(query.BoundaryId?.toString(), 10);

  if (isNaN(BoundaryId)) {
    throw createError({
      statusCode: 400,
      statusMessage: `Invalid BoundaryId ${query.BoundaryId}`,
    });
  }

  const boundary = await Boundary.findOne({
    include: [
      {
        model: Boundary_User,
      },
      {
        model: System,
      },
    ],
    where: {
      id: BoundaryId,
    },
  });

  if (!boundary) {
    throw createError({
      statusCode: 404,
      statusMessage: `Boundary not Found. BoundaryId: ${query.BoundaryId}`,
    });
  }

  if (!checkResult.BoundaryRoleId) {
    throw createError({
      statusCode: 401,
      statusMessage: "Permission Not Granted. Not a member of this Enclave",
    });
  }

  const config = useRuntimeConfig();
  const requestDir = await fs
    .mkdtemp(path.join(config.temp_folder, "checklist-export-"))
    .catch((error) => {
      logger.error(`Failed to create checklist export directory: ${error}`);
      throw createError({ statusCode: 503, statusMessage: "Unable to create Checklist." });
    });
  const dirPath = path.join(requestDir, "checklists");
  const zipFileName = path.join(requestDir, "checklists.zip");

  try {
    await fs.mkdir(dirPath);
    for (const system of boundary.Systems ?? []) {
      const rawFolderName = groupValue === "host" ? system.hostName || system.name : system.name;

      const folderName = `${safeName(rawFolderName, "system")}-${system.id}`;
      const systemPath = path.join(dirPath, folderName);

      try {
        await fs.mkdir(systemPath, { recursive: true });
      } catch (error) {
        logger.error(`Unabled to create systemPath dir ${systemPath} error msg -> ${error}`);
        throw createError({
          statusCode: 503,
          statusMessage: "Unable to create Checklist.",
        });
      }

      if (singleStigPerCkl) {
        const cklStrings = await buildCklString(system.id, true, ignoreOverrides);
        const usedNames = new Set<string>();

        for (const cklString of cklStrings) {
          const jsonCkl = await parseStringPromise(cklString, { explicitArray: false });
          let stigArrayFromCkl = jsonCkl.CHECKLIST.STIGS.iSTIG;

          if (!Array.isArray(stigArrayFromCkl)) {
            stigArrayFromCkl = [stigArrayFromCkl];
          }

          const cklStigId = getSI_DataByName(stigArrayFromCkl[0].STIG_INFO.SI_DATA, "stigid");

          const safeStigId = safeName(cklStigId, "unknown");
          const fileName = uniqueFileName(usedNames, safeStigId);

          await fs.writeFile(path.join(systemPath, `${fileName}.ckl`), cklString);
        }
      } else {
        const cklString = await buildCklString(system.id, false, ignoreOverrides);
        if (!cklString) continue;
        const fileName = safeName(system.name, `system-${system.id}`);

        await fs.writeFile(path.join(systemPath, `${fileName}.ckl`), cklString);
      }
    }

    await zipDirectoryContents(dirPath, zipFileName);

    const stream = createReadStream(zipFileName);
    setResponseHeader(event, "Cache-Control", "no-store");
    setResponseHeader(event, "Content-Disposition", `attachment; filename="${boundary.name}.zip"`);
    setResponseHeader(event, "Content-Type", "application/octet-stream");

    await pipeline(stream, event.node.res);
  } finally {
    await fs.rm(requestDir, { recursive: true, force: true }).catch((error) => {
      logger.error(`Failed to clean up checklist export: ${error}`);
    });
  }
});
