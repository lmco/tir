import * as fs from "fs";
import * as path from "path";
import { MalformedXmlError, validateXml, XmlTooLargeError } from "../../../utils/validateXml";
import { importChecklist, importChecklistV3 } from "../../../utils/checklist";
import { logCklSchemaFindings } from "../../../utils/cklSchema";
import { ChecklistV3 } from "../../../utils/checklist_v3";
import { importXccdf } from "../../../utils/xccdf";
import { System } from "../../../../db/models";
import { importNessus } from "~/server/utils/nessus";
const MAX_IMPORT_FILE_BYTES = 100 * 1024 * 1024;

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const { analysisId, assignments = [], statusOnly } = body;

  if (!analysisId) {
    throw createError({
      statusCode: 400,
      statusMessage: "Missing analysisId.",
    });
  }
  if (
    typeof analysisId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(analysisId)
  ) {
    throw createError({
      statusCode: 400,
      statusMessage: "Invalid analysisId.",
    });
  }

  const config = useRuntimeConfig();
  const sessionDir = path.join(config.temp_folder, "imports", analysisId);
  const analysisPath = path.join(sessionDir, "analysis.json");

  if (!fs.existsSync(analysisPath)) {
    throw createError({
      statusCode: 400,
      statusMessage: "Analysis not found.",
    });
  }

  const analysis = JSON.parse(fs.readFileSync(analysisPath, "utf8"));
  const analyzableFiles = analysis.analyzableFiles ?? [];
  const autoMatched = analysis.autoMatched ?? [];
  const receivedAssignments = assignments ?? [];
  const checkResult = await userCheck(event, undefined, analysis.boundaryId, undefined);

  if (!checkResult.BoundaryRoleId) {
    throw createError({
      statusCode: 403,
      statusMessage: "Not a Member of this Boundary",
    });
  }
  if (checkResult.BoundaryRoleId === 4) {
    throw createError({
      statusCode: 403,
      statusMessage: "Reviewers are unable to edit Boundaries",
    });
  }
  if (analysis.uploadedByUserId !== checkResult.user.id) {
    throw createError({
      statusCode: 403,
      statusMessage: "You cannot commit another user's import session.",
    });
  }
  const commitDir = path.join(sessionDir, ".committing");
  const outcomePath = path.join(commitDir, "outcome.json");
  if (statusOnly === true) {
    if (fs.existsSync(outcomePath)) {
      return JSON.parse(fs.readFileSync(outcomePath, "utf8"));
    }
    return { status: fs.existsSync(commitDir) ? "processing" : "unconfirmed" };
  }

  const boundarySystems = await System.findAll({
    where: { BoundaryId: analysis.boundaryId },
    attributes: ["id"],
  });

  const validSystemIds = new Set(boundarySystems.map((system) => system.id));

  if (!Array.isArray(receivedAssignments)) {
    throw createError({
      statusCode: 400,
      statusMessage: "Invalid assignments.",
      data: { noWrites: true },
    });
  }

  const invalidAssignment = [...receivedAssignments, ...autoMatched].some(
    ({ systemId }) => !validSystemIds.has(Number(systemId)),
  );

  if (invalidAssignment) {
    throw createError({
      statusCode: 403,
      statusMessage: "System does not belong to this Boundary.",
      data: { noWrites: true },
    });
  }

  try {
    fs.mkdirSync(commitDir);
  } catch (error) {
    if (["EEXIST", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      throw createError({
        statusCode: 409,
        statusMessage: "This import is already processing or has expired.",
      });
    }
    throw error;
  }

  const updateSystemLastUpdate = async (systemIds: number[]) => {
    if (!systemIds.length) return;

    await System.update(
      { lastUpdate: new Date().toISOString() },
      {
        where: {
          id: [...new Set(systemIds)],
          BoundaryId: analysis.boundaryId,
        },
      },
    );
  };
  // Keep the outcome and analysis owner metadata until the session expires, but remove staged files.
  const saveOutcome = (outcome: {
    status: "complete" | "failed";
    success: boolean;
    filesWritten: number;
    filesSkipped: number;
    skippedFiles: string[];
  }) => {
    const pendingPath = path.join(commitDir, "outcome.tmp");
    fs.writeFileSync(pendingPath, JSON.stringify(outcome));
    fs.renameSync(pendingPath, outcomePath);
  };

  const skippedFiles: string[] = [];
  let filesWritten = 0;
  try {
    for (const file of analyzableFiles) {
      if (typeof file.fileId !== "string" || !file.fileId) {
        throw createError({
          statusCode: 400,
          statusMessage: "Invalid analysis file ID. Please re-upload.",
        });
      }

      const assignment = receivedAssignments.find((a: any) => a.fileId === file.fileId);
      const autoMatch = autoMatched.find((a: any) => a.fileId === file.fileId);

      const systemId = Number(assignment?.systemId ?? autoMatch?.systemId);

      const hasNessusMatches =
        file.ext === ".nessus" &&
        [...receivedAssignments, ...autoMatched].some(
          (match: any) => match.type === "nessus" && match.fileId === file.fileId,
        );

      if (!systemId && !hasNessusMatches) {
        skippedFiles.push(file.originalName);
        continue;
      }

      if (fs.statSync(file.path).size > MAX_IMPORT_FILE_BYTES) {
        throw createError({
          statusCode: 413,
          statusMessage: `File too large to import: ${file.originalName}`,
        });
      }

      const fileBuffer = fs.readFileSync(file.path);

      if (file.ext === ".ckl") {
        if (!systemId) continue;
        logCklSchemaFindings(fileBuffer, file.originalName);
        const result = await importChecklist(fileBuffer.toString("utf-8"), systemId);
        if (result.error) {
          skippedFiles.push(file.originalName);
          continue;
        }
        await updateSystemLastUpdate([systemId]);
        filesWritten++;
      }

      if (file.ext === ".cklb") {
        if (!systemId) continue;
        const checklistData: ChecklistV3 = JSON.parse(fileBuffer.toString("utf-8"));
        // The importer is not transactional. Earlier STIG writes in a failed file remain.
        const result = await importChecklistV3(checklistData, systemId);
        if (result.error) {
          skippedFiles.push(file.originalName);
          continue;
        }
        await updateSystemLastUpdate([systemId]);
        filesWritten++;
      }

      if (file.ext === ".nessus") {
        const autoMatches = autoMatched
          .filter((match: any) => match.type === "nessus" && match.fileId === file.fileId)
          .map((match: any) => ({
            SystemId: Number(match.systemId),
            NessusHostName: match.hostName,
          }));

        const assignedMatches = receivedAssignments
          .filter(
            (assignment: any) => assignment.type === "nessus" && assignment.fileId === file.fileId,
          )
          .map((assignment: any) => ({
            SystemId: Number(assignment.systemId),
            NessusHostName: assignment.hostName,
          }));

        const nessusMatches = [...autoMatches, ...assignedMatches];

        if (nessusMatches.length > 0) {
          await importNessus(fileBuffer.toString("utf-8"), nessusMatches);
          await updateSystemLastUpdate(nessusMatches.map((match) => match.SystemId));
          filesWritten++;
        }
      }

      if (file.ext === ".xml") {
        if (!assignment?.systemId){
          skippedFiles.push(file.originalName);
          continue;
        } 

        let isValid = false;

        try {
          isValid = verifyXccdf(fileBuffer, file.originalName);
        } catch (error) {
          if (![400, 413].includes((error as { statusCode?: number }).statusCode ?? 0)) {
            throw error;
          }
        }

        if (!isValid) {
          skippedFiles.push(file.originalName);
          continue;
        }

        try {
          await importXccdf(fileBuffer.toString("utf-8"), systemId);
        } catch (error) {
          // importXccdf answers 415 before writing anything when the library lacks the benchmark's STIG.
          if ((error as { statusCode?: number }).statusCode !== 415) {
            throw error;
          }
          skippedFiles.push(file.originalName);
          continue;
        }
        await updateSystemLastUpdate([systemId]);
        filesWritten++;
      }
    }
    const outcome = {
      status: "complete" as const,
      success: true,
      filesWritten,
      filesSkipped: skippedFiles.length,
      skippedFiles,
    };
    saveOutcome(outcome);
    return outcome;
  } catch (error) {
    try {
      saveOutcome({
        status: "failed",
        success: false,
        filesWritten,
        filesSkipped: skippedFiles.length,
        skippedFiles,
      });
    } catch (outcomeError) {
      logger.error(`Failed to save import outcome: ${outcomeError}`);
    }
    throw error;
  } finally {
    for (const directory of ["uploads", "extracted"]) {
      try {
        fs.rmSync(path.join(sessionDir, directory), { recursive: true, force: true });
      } catch (error) {
        logger.error(`Failed to clean up staged import files: ${error}`);
      }
    }
  }
});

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
