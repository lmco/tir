import * as fs from "fs";
import * as path from "path";
import { pipeline } from "node:stream/promises";
import { open, type ZipFile, type Entry } from "yauzl";
import { DateTime } from "luxon";
import { Op, UniqueConstraintError } from "sequelize";
import {
  Assessment,
  AssessmentItem,
  StigData,
  StigLibrary,
  System,
  Stig,
  StigAlias,
} from "../../db/models";
import { hashFile } from "./hash";
import { createBlankAssessment } from "./assessments";
import { touchSystem } from "./touchSystem";
import { recomputeAndSummarize, type RevisionSummary } from "./libraryRevisions";
import { importJobWorkDir } from "./importJobFiles";

import type { ParseStigResults } from "./importStig";
import type { ProgressStreamer } from "~/server/utils/progressBar";

export type Classification = "U" | "FOUO" | "CUI";

export type ProcessLibraryResults = {
  stigProcessed: number;
  newStigCount: number;
  updatedStigCount: number;
  unchangedStigCount: number;
  xmlsExtracted: number;
  classification: Classification;
  libraryDate: string;
  skippedPackages: string[];
  failedStigs: string[];
  revision: RevisionSummary | null;
};

type AssessmentMigration = {
  system: System;
  assessment: Assessment;
  oldStig: Stig | null;
  newStig: Stig | null;
};

async function* currentAssessments(
  boundaryId: number,
  newStigLibraryId: number,
): AsyncGenerator<AssessmentMigration> {
  const boundarySystems = await System.findAll({ where: { BoundaryId: boundaryId } });
  for (const system of boundarySystems) {
    const assessments = await Assessment.findAll({
      where: { SystemId: system.id, succeededByAssessmentId: { [Op.is]: null } },
      include: [
        {
          model: System,
          attributes: [],
          required: true,
          include: [
            {
              model: Stig,
              attributes: [],
              through: { attributes: [] },
              where: { id: { [Op.col]: "Assessment.StigId" } },
              required: true,
            },
          ],
        },
      ],
    });
    for (const assessment of assessments) {
      const oldStig = await Stig.findOne({ where: { id: assessment.StigId } });
      const newStig = oldStig ? await findStigByStigId(oldStig.stigid, newStigLibraryId) : null;
      yield { system, assessment, oldStig, newStig };
    }
  }
}

const isUntouched = (check: AssessmentItem) =>
  check.status === "Not_Reviewed" &&
  !check.comments &&
  !check.finding_details &&
  !check.statusOverride &&
  !check.severityOverride;

async function copyCheckResults(oldAssessmentId: number, newAssessmentId: number): Promise<void> {
  const include = [{ model: StigData, attributes: ["vuln_num", "rule_id"] }];
  const oldChecks = await AssessmentItem.findAll({
    where: { AssessmentId: oldAssessmentId },
    include,
  });
  const newChecks = await AssessmentItem.findAll({
    where: { AssessmentId: newAssessmentId },
    include,
  });

  for (const check of newChecks) {
    const matchingCheck = findMatch(check, oldChecks);
    if (!matchingCheck || !isUntouched(check)) continue;
    check.status = matchingCheck.status;
    check.comments = matchingCheck.comments;
    check.finding_details = matchingCheck.finding_details;
    check.severityOverride = matchingCheck.severityOverride;
    check.severityOverrideJustification = matchingCheck.severityOverrideJustification;
    check.AssessmentId = newAssessmentId;
    await check.save();
  }
}

async function dropOrReplaceAssessment(
  boundaryId: number,
  { system, assessment, oldStig, newStig }: AssessmentMigration,
): Promise<void> {
  if (!newStig) {
    if (oldStig) {
      await Assessment.destroy({ where: { SystemId: system.id, StigId: oldStig.id } });
      await system.removeStig(oldStig);
    }
    return;
  }

  const newAssessment =
    (await Assessment.findOne({
      where: {
        SystemId: system.id,
        StigId: newStig.id,
        succeededByAssessmentId: { [Op.is]: null },
      },
    })) ?? (await createBlankAssessment(assessment.SystemId, newStig.id));
  await createEvaluation(boundaryId, newStig.id);
  await copyCheckResults(assessment.id, newAssessment.id);
  assessment.succeededByAssessmentId = newAssessment.id;
  await assessment.save();
  await system.addStig(newStig);
  if (oldStig) await system.removeStig(oldStig);
}

async function migrateAssessment(
  boundaryId: number,
  migration: AssessmentMigration,
): Promise<void> {
  const { system, oldStig, newStig } = migration;
  if (oldStig && newStig && oldStig.id === newStig.id) return;
  if (!oldStig && !newStig) return;

  // Before, so a failure partway still leaves a newer lastUpdate. After, so a poll that
  // ran between the two sees the finished change as newer.
  await touchSystem(system.id);
  await dropOrReplaceAssessment(boundaryId, migration);
  await touchSystem(system.id);
}

export const migrateBoundary = async (
  boundaryId: number,
  newStigLibraryId: number,
): Promise<{ results: string }> => {
  try {
    for await (const migration of currentAssessments(boundaryId, newStigLibraryId)) {
      await migrateAssessment(boundaryId, migration);
    }
    return { results: "Success" };
  } catch (error) {
    logger.error(error);
    throw createError({
      statusCode: 400,
      statusMessage: "Error with Migration",
    });
  }
};

export const checkBoundary = async (
  boundaryId: number,
  newStigLibraryId: number,
): Promise<{ results: { stigid: string; version: string }[] }> => {
  try {
    const reviewStigs = new Map<number, { stigid: string; version: string }>();
    for await (const { oldStig, newStig } of currentAssessments(boundaryId, newStigLibraryId)) {
      if (!oldStig || newStig) continue;
      reviewStigs.set(oldStig.id, {
        stigid: oldStig.stigid,
        version: `v${oldStig.version}r${oldStig.stigRelease}`,
      });
    }
    return { results: [...reviewStigs.values()] };
  } catch (error) {
    logger.error(error);
    throw createError({
      statusCode: 400,
      statusMessage: "Error with Migration Check",
    });
  }
};

export const findMatch = (check: AssessmentItem, array: AssessmentItem[]) => {
  // return array.find((item) => item.StigDatum?.vuln_num === check.StigDatum?.vuln_num);
  return array.find((item) => item.StigDatum?.rule_id === check.StigDatum?.rule_id);
};

const CLASSIFICATION_RANK: Record<Classification, number> = { U: 0, FOUO: 1, CUI: 2 };

export const classificationFromPackageName = (name: string): Classification | null => {
  const match = /^(CUI|FOUO|U)_/.exec(name);
  return match ? (match[1] as Classification) : null;
};

const highestClassification = (values: Classification[]): Classification =>
  values.reduce(
    (max, value) => (CLASSIFICATION_RANK[value] > CLASSIFICATION_RANK[max] ? value : max),
    "U",
  );

const readBenchmarkDate = (xmlFilePath: string): string | null => {
  const fd = fs.openSync(xmlFilePath, "r");
  try {
    const buffer = Buffer.alloc(65536);
    const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const header = buffer.toString("utf8", 0, bytesRead);
    const match = header.match(/<status\b[^>]*\bdate="([^"]+)"/);
    return match ? match[1] : null;
  } finally {
    fs.closeSync(fd);
  }
};

const deriveLibraryDate = (xmlFiles: string[]): string => {
  let newest: DateTime | null = null;
  for (const xmlFile of xmlFiles) {
    const raw = readBenchmarkDate(xmlFile);
    if (!raw) continue;
    const parsed = DateTime.fromISO(raw);
    if (!parsed.isValid) continue;
    if (!newest || parsed > newest) {
      newest = parsed;
    }
  }
  if (!newest) {
    throw new Error("Unable to determine library date from benchmark status dates.");
  }
  return newest.toISODate() as string;
};

async function librarySaveError(
  error: unknown,
  originalName: string,
  hash: string,
): Promise<Error> {
  if (!(error instanceof UniqueConstraintError)) {
    logger.error("Error saving Library Entry.", { cause: error });
    return new Error("Error saving Library Entry.");
  }
  for (const element of error.errors) {
    logger.error(`[ERROR] ${originalName} ${element.message}`);
  }
  const existing = await StigLibrary.findOne({ where: { hash } });
  if (existing && !existing.importedDate) {
    return new Error(
      `The previous import of this file did not finish. Review incomplete library ${existing.id} (${existing.filename}) on the Libraries page. If it is no longer in use, delete it before uploading the file again.`,
      { cause: error },
    );
  }
  return new Error(
    `This exact file was already imported as library ${existing?.id} (${existing?.filename}).`,
    { cause: error },
  );
}

async function saveLibraryRow(
  originalName: string,
  hash: string,
  classification: Classification,
  libraryDate: string,
  streamer: ProgressStreamer,
): Promise<StigLibrary> {
  const newLibrary = StigLibrary.build({
    filename: originalName,
    hash,
    classification,
    libraryDate,
  });
  try {
    await newLibrary.save();
  } catch (error) {
    throw await librarySaveError(error, originalName, hash);
  }
  streamer.status(`STIG Library Saved: ${newLibrary.dataValues.id}`);
  streamer.saved(newLibrary.dataValues.id);

  const saved = await StigLibrary.findOne({ where: { hash } });
  if (!saved) {
    throw new Error("Unable to load saved STIG Library.");
  }
  return saved;
}

function tallyParseResult(results: ProcessLibraryResults, parseResults: ParseStigResults): void {
  if (parseResults.newStig) {
    results.newStigCount++;
  } else if (parseResults.newCheckCount === 0) {
    results.unchangedStigCount++;
  } else {
    results.updatedStigCount++;
  }
}

async function importXmlFile(
  xmlFile: string,
  library: StigLibrary,
  results: ProcessLibraryResults,
  streamer: ProgressStreamer,
): Promise<void> {
  const name = path.basename(xmlFile);
  let parseResults: ParseStigResults | null = null;
  try {
    parseResults = await parseXmlStig(xmlFile, library);
  } catch {
    logger.error(`Error Parsing STIG: ${name}`);
  }
  if (!parseResults || parseResults.errorCheckCount > 0) {
    results.failedStigs.push(name);
    streamer.status(`Failed to import ${name} - see the server log.`);
    return;
  }
  tallyParseResult(results, parseResults);
}

function reportRevision(
  revision: RevisionSummary | null,
  classification: Classification,
  libraryDate: string,
  streamer: ProgressStreamer,
): void {
  if (!revision || revision.groupSize <= 1) return;
  streamer.status(
    `Same-date group (${classification} ${libraryDate}) now holds ${revision.groupSize} libraries; ` +
      `this one is "${revision.label ?? "unlabelled"}".`,
  );
  if (!revision.diff) return;

  const { againstLibraryId, changed, added, removed } = revision.diff;
  if (changed.length + added.length + removed.length === 0) {
    streamer.status(
      `Identical benchmark set to library ${againstLibraryId} - likely a duplicate upload; delete one.`,
    );
    return;
  }
  streamer.status(
    `Differs from library ${againstLibraryId}: ` +
      `${changed.length} updated, ${added.length} added, ${removed.length} removed.`,
  );
}

export const processLibrary = async (
  sourceZip: string,
  jobUid: string,
  originalName: string,
  streamer: ProgressStreamer,
): Promise<ProcessLibraryResults> => {
  const outputDirPath = importJobWorkDir(jobUid);
  if (!fs.existsSync(outputDirPath)) {
    fs.mkdirSync(outputDirPath, { recursive: true });
  }

  const hash = await hashFile(sourceZip);
  const { xmlFiles, importedPackages, skippedPackages } = await extractLibrary(
    sourceZip,
    outputDirPath,
  );

  if (importedPackages.length === 0) {
    throw new Error("No marked STIG packages ({U,CUI,FOUO}_) found; nothing imported.");
  }
  if (skippedPackages.length > 0) {
    streamer.status(
      `Skipped ${skippedPackages.length} unmarked package(s): ${skippedPackages.join(", ")}`,
    );
  }

  const classification = highestClassification(importedPackages.map((pkg) => pkg.classification));
  const libraryDate = deriveLibraryDate(xmlFiles);
  const newStigLibrary = await saveLibraryRow(
    originalName,
    hash,
    classification,
    libraryDate,
    streamer,
  );

  fs.renameSync(sourceZip, path.join(outputDirPath, path.basename(sourceZip)));

  const results: ProcessLibraryResults = {
    stigProcessed: 0,
    newStigCount: 0,
    updatedStigCount: 0,
    unchangedStigCount: 0,
    xmlsExtracted: xmlFiles.length,
    classification,
    libraryDate,
    skippedPackages,
    failedStigs: [],
    revision: null,
  };

  streamer.status(`Extracted ${xmlFiles.length} XML files.`);
  streamer.progress(0);
  for (const [i, xmlFile] of xmlFiles.entries()) {
    await importXmlFile(xmlFile, newStigLibrary, results, streamer);
    streamer.status(`Processed file ${i + 1}/${xmlFiles.length}: ${path.basename(xmlFile)}`);
    streamer.progress(Math.round(((i + 1) / xmlFiles.length) * 100));
  }
  streamer.progress(100);
  if (results.failedStigs.length > 0) {
    streamer.status(
      `${results.failedStigs.length} STIG(s) failed to import: ${results.failedStigs.join(", ")}`,
    );
  }

  newStigLibrary.importedDate = DateTime.now().toISO();
  await newStigLibrary.save();

  results.revision = await recomputeAndSummarize(newStigLibrary);
  reportRevision(results.revision, classification, libraryDate, streamer);

  return results;
};

type ExtractedLibrary = {
  xmlFiles: string[];
  importedPackages: { name: string; classification: Classification }[];
  skippedPackages: string[];
};


const openZip = (zipPath: string): Promise<ZipFile> =>
  new Promise((resolve, reject) => {
    open(zipPath, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        reject(err ?? new Error("Unable to open ZIP"));
        return;
      }
      resolve(zipfile);
    });
  });

const safeJoin = (baseDir: string, entryName: string): string => {
  const base = path.resolve(baseDir);
  const target = path.resolve(base, entryName);
  if (target !== base && !target.startsWith(base + path.sep)) {
    throw new Error(`Unsafe ZIP entry path: ${entryName}`);
  }
  return target;
};

const extractEntryToFile = async (
  zipfile: ZipFile,
  entry: Entry,
  destination: string,
): Promise<void> => {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  return new Promise((resolve, reject) => {
    zipfile.openReadStream(entry, (err, stream) => {
      if (err || !stream) {
        reject(err ?? new Error("Unable to read ZIP entry"));
        return;
      }
      pipeline(stream, fs.createWriteStream(destination))
        .then(resolve)
        .catch(reject);
    });
  });

};

const forEachZipEntry = (
  zipfile: ZipFile,
  handler: (entry: Entry) => Promise<void>,
): Promise<void> =>
  new Promise((resolve, reject) => {
    zipfile.on("entry", (entry) => {
      (async () => {
        try {
          await handler(entry);
          zipfile.readEntry();
        } catch (error) {
          reject(error);
        }
      })();
    });
    zipfile.once("end", resolve);
    zipfile.once("error", reject);
    zipfile.readEntry();
  });

const extractLibrary = async (
  sourceZip: string,
  outputDirectory: string,
): Promise<ExtractedLibrary> => {
  const temporaryExtraction = path.join(outputDirectory, "tempExtraction");
  const xmlFiles: string[] = [];
  const importedPackages: ExtractedLibrary["importedPackages"] = [];
  const skippedPackages: string[] = [];

  fs.mkdirSync(temporaryExtraction, { recursive: true });

  try {
    const mainZip = await openZip(sourceZip);
    try {
      let packageIndex = 0;

      await forEachZipEntry(mainZip, async (entry) => {
        if (entry.fileName.endsWith("/")) return;
        if (path.extname(entry.fileName).toLowerCase() !== ".zip") return;

        const name = path.basename(entry.fileName);
        const classification = classificationFromPackageName(name);

        if (!classification) {
          skippedPackages.push(name);
          return;
        }

        const packageFolder = `package-${packageIndex++}`;
        const packageDir = safeJoin(temporaryExtraction, packageFolder);
        const xmlDirectory = safeJoin(outputDirectory, packageFolder);
        const nestedZipPath = safeJoin(packageDir, name);
        await extractEntryToFile(mainZip, entry, nestedZipPath);

        const nestedZip = await openZip(nestedZipPath);
        try {
          await forEachZipEntry(nestedZip, async (nestedEntry) => {
            if (nestedEntry.fileName.endsWith("/")) return;
            if (path.extname(nestedEntry.fileName).toLowerCase() !== ".xml") return;

            const destination = safeJoin(
              xmlDirectory,
              nestedEntry.fileName,
            );
            await extractEntryToFile(nestedZip, nestedEntry, destination);
            xmlFiles.push(destination);
          });
        } finally {
          nestedZip.close();
        }

        importedPackages.push({ name, classification });
      });
    } finally {
      mainZip.close();
    }

    return { xmlFiles, importedPackages, skippedPackages };
  } finally {
    fs.rmSync(temporaryExtraction, { recursive: true, force: true });
  }
};

export const findStigByStigId = async (
  stigid: string,
  stigLibraryId: number,
): Promise<Stig | null> => {
  const stigAliases = await StigAlias.findAll({
    where: {
      alias: stigid,
    },
  });
  const aliasTocheck: string[] = [stigid];
  for (const stigAlias of stigAliases) {
    aliasTocheck.push(stigAlias.identifier);
  }
  for (const alias of aliasTocheck) {
    const stigMatch = await Stig.findOne({
      where: {
        stigid: alias,
      },
      include: [
        {
          model: StigLibrary,
          attributes: [],
          where: {
            id: stigLibraryId,
          },
        },
      ],
    });
    if (stigMatch) {
      return stigMatch;
    }
  }
  return null;
};
