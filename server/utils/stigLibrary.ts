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
  Evaluation,
  EvaluationItem,
  Boundary,
  Milestone,
} from "../../db/models";
import { hashFile } from "./hash";
import { createBlankAssessment } from "./assessments";
import { createEvaluation } from "./evaluations";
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

type StigMapping = {
  system: System;
  oldStig: Stig;
  newStig: Stig | null;
};

async function resolveBoundaryStigMappings(
  boundaryId: number,
  newStigLibraryId: number,
): Promise<StigMapping[]> {
  const systems = await System.findAll({ where: { BoundaryId: boundaryId } });

  const mappings: StigMapping[] = [];

  for (const system of systems) {
    const activeStigs = await system.getStigs();

    for (const oldStig of activeStigs) {
      const newStig = await findStigByStigId(oldStig.stigid, newStigLibraryId);
      mappings.push({ system, oldStig, newStig });
    }
  }

  return mappings;
}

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

const isEmpty = (val: unknown): boolean =>
  val == null || (typeof val === "string" && val.trim() === "");

const isUntouchedEval = (check: EvaluationItem) =>
  isEmpty(check.Office_Org) &&
  isEmpty(check.Resources_Required) &&
  isEmpty(check.Scheduled_Completion_Date) &&
  isEmpty(check.Milestone_Changes) &&
  isEmpty(check.Poam_Comments) &&
  isEmpty(check.Mitigations) &&
  isEmpty(check.Severity) &&
  isEmpty(check.Relevance_of_Threat) &&
  isEmpty(check.Likelihood) &&
  isEmpty(check.Impact) &&
  isEmpty(check.Impact_Description) &&
  isEmpty(check.Residual_Risk_Level) &&
  isEmpty(check.Recommendations) &&
  !(check.Milestones?.length);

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
    if (!matchingCheck) {
      continue;
    }
    if (!isUntouched(check)) {
      continue;
    }

    check.status = matchingCheck.status;
    check.comments = matchingCheck.comments;
    check.finding_details = matchingCheck.finding_details;
    check.severityOverride = matchingCheck.severityOverride;
    check.severityOverrideJustification = matchingCheck.severityOverrideJustification;
    check.AssessmentId = newAssessmentId;
    await check.save();
  }
}

export type EvaluationMigrationSummary = {
  migratedCount: number;
  vulnOnlyMigratedCount: number;
  newUnmatchedCount: number;
  obsoleteCount: number;
};

async function copyCheckResultsEvaluation(
  oldEvaluationId: number,
  newEvaluationId: number,
  summary: EvaluationMigrationSummary,
): Promise<void> {
  const stigInclude = { model: StigData, attributes: ["vuln_num", "rule_id"] };

  const oldChecks = await EvaluationItem.findAll({
    where: { EvaluationId: oldEvaluationId },
    include: [
      stigInclude,
      {
        model: Milestone,
        required: false, 
      },
    ],
  });

  const newChecks = await EvaluationItem.findAll({
    where: { EvaluationId: newEvaluationId },
    include: [
      stigInclude,  // Needed so findMatchEval can read vuln_num & rule_id
      {
        model: Milestone,
        required: false, 
      },
    ],
  });

  const MIGRATION_PREFIX = "[THIS EVALUATION HAS BEEN MIGRATED, PLEASE VERIFY ACCURACY]";
  const matchedOldCheckIds = new Set<number>();

  let copiedCount = 0;
  let vulnOnlyCount = 0;
  let unmatchedCount = 0;

  for (const check of newChecks) {
    const { match: matchingCheck, matchType } = findMatchEval(check, oldChecks);
    if (!matchingCheck || matchType === "none") {
      unmatchedCount++;
      continue;
    }

    matchedOldCheckIds.add(matchingCheck.id);

    if (!isUntouchedEval(check)) {
      continue;
    }

    const oldMilestones = (matchingCheck as any).Milestones as Milestone[] | undefined;
    if (oldMilestones?.length) {
      for (const milestone of oldMilestones) {
        const { id, ...milestoneFields } = milestone.get({ plain: true });
        await Milestone.findOrCreate({
          where: {
            EvaluationItemId: check.id,
            item: milestoneFields.item,
            completion_date: milestoneFields.completion_date,
          },
          defaults: {
            ...milestoneFields,
            EvaluationItemId: check.id,
            creationDate: DateTime.now().toISO(),
            lastUpdate: DateTime.now().toISO(),
          },
        });
      }
    }

    const hasContent = !isUntouchedEval(matchingCheck);

    check.Office_Org = matchingCheck.dataValues.Office_Org;
    check.Resources_Required = matchingCheck.dataValues.Resources_Required;
    check.Scheduled_Completion_Date = matchingCheck.dataValues.Scheduled_Completion_Date;
    check.Milestone_Changes = matchingCheck.dataValues.Milestone_Changes;
    check.Poam_Comments = matchingCheck.dataValues.Poam_Comments;
    if (matchType === "vuln") {
      const existingComment = matchingCheck.dataValues.Poam_Comments?.trim() ?? '';
      if (hasContent) {
        check.Poam_Comments = existingComment.startsWith(MIGRATION_PREFIX)
          ? existingComment
          : `${MIGRATION_PREFIX} ${existingComment}`;
      }

      if (hasContent) {
        vulnOnlyCount++;
      }
    }

    check.Mitigations = matchingCheck.dataValues.Mitigations;
    check.Severity = matchingCheck.dataValues.Severity;
    check.Relevance_of_Threat = matchingCheck.dataValues.Relevance_of_Threat;
    check.Likelihood = matchingCheck.dataValues.Likelihood;
    check.Impact = matchingCheck.dataValues.Impact;
    check.Impact_Description = matchingCheck.dataValues.Impact_Description;
    check.Residual_Risk_Level = matchingCheck.dataValues.Residual_Risk_Level;
    check.Recommendations = matchingCheck.dataValues.Recommendations;
    check.creationDate = matchingCheck.dataValues.creationDate;
    check.lastUpdate = DateTime.now().toISO();
    check.EvaluationId = newEvaluationId;
    await check.save();

    if (hasContent) {
      copiedCount++;
    }
  }

  const obsoleteCount = oldChecks.filter((oldCheck) => !matchedOldCheckIds.has(oldCheck.id)).length;

  summary.migratedCount += copiedCount;
  summary.vulnOnlyMigratedCount += vulnOnlyCount;
  summary.newUnmatchedCount += unmatchedCount;
  summary.obsoleteCount += obsoleteCount;
}

async function migrateAssessment(
  system: System,
  oldStig: Stig,
  newStig: Stig | null,
): Promise<boolean> {
  if (newStig && oldStig.id === newStig.id) {
    return false;
  }

  const oldAssessment = await Assessment.findOne({
    where: {
      SystemId: system.id,
      StigId: oldStig.id,
      succeededByAssessmentId: { [Op.is]: null },
    },
  });
  if (!oldAssessment) {
    return false;
  }

  if (!newStig) {
    await Assessment.destroy({
      where: { SystemId: system.id, StigId: oldStig.id },
    });
    return true;
  }

  const existingNewAssessment = await Assessment.findOne({
    where: {
      SystemId: system.id,
      StigId: newStig.id,
      succeededByAssessmentId: { [Op.is]: null },
    },
  });

  const newAssessment =
    existingNewAssessment ?? (await createBlankAssessment(system.id, newStig.id));

  await copyCheckResults(oldAssessment.id, newAssessment.id);
  oldAssessment.succeededByAssessmentId = newAssessment.id;
  await oldAssessment.save();
  return true;
}

export const migrateBoundary = async (
  boundaryId: number,
  newStigLibraryId: number,
): Promise<{ results: string, migrated: number, vulnOnly: number, unmatched: number, obsolete: number }> => {
  try {
    const mappings = await resolveBoundaryStigMappings(boundaryId, newStigLibraryId);
    const migratablePairs = new Set<string>();

    // Preflight assessments without changing any data.
    for (const { system, oldStig } of mappings) {
      const oldAssessment = await Assessment.findOne({
        where: {
          SystemId: system.id,
          StigId: oldStig.id,
          succeededByAssessmentId: { [Op.is]: null },
        },
      });

      if (oldAssessment) {
        migratablePairs.add(`${system.id}:${oldStig.id}`);
      }
    }

    const evaluationSummary: EvaluationMigrationSummary = {
      migratedCount: 0,
      vulnOnlyMigratedCount: 0,
      newUnmatchedCount: 0,
      obsoleteCount: 0,
    };

    const uniqueBoundaryStigs = new Map<
      number,
      { oldStig: Stig; newStig: Stig | null }
    >();

    for (const { oldStig, newStig } of mappings) {
      uniqueBoundaryStigs.set(oldStig.id, { oldStig, newStig });
    }

    // Evaluations are migrated or removed only after all systems on
    // that STIG are confirmed to have a current assessment.
    for (const { oldStig, newStig } of uniqueBoundaryStigs.values()) {
      if (newStig && oldStig.id === newStig.id) continue;

      const stigMappings = mappings.filter(
        (mapping) => mapping.oldStig.id === oldStig.id,
      );

      const allSystemsMigratable = stigMappings.every((mapping) =>
        migratablePairs.has(`${mapping.system.id}:${oldStig.id}`),
      );
      if (!allSystemsMigratable) {
        if (newStig) {
          const existingEvaluation = await Evaluation.findOne({
            where: { BoundaryId: boundaryId, StigId: newStig.id },
          });
          if (!existingEvaluation) {
            await createEvaluation(boundaryId, newStig.id);
          }
        }
        continue;
      }

      await migrateEvaluation(
        boundaryId,
        oldStig,
        newStig,
        evaluationSummary,
      );
    }

    // Now assess migrations and STIG swaps can use the original mappings.
    const migratedPairs = new Set<string>();

    for (const { system, oldStig, newStig } of mappings) {
      if (newStig && oldStig.id === newStig.id) continue;

      const migrated = await migrateAssessment(system, oldStig, newStig);
      if (!migrated) continue;

      migratedPairs.add(`${system.id}:${oldStig.id}`);

      if (newStig) {
        await system.addStig(newStig);
      }
      await system.removeStig(oldStig);
    }

    return {
      results: "Success",
      migrated: evaluationSummary.migratedCount,
      vulnOnly: evaluationSummary.vulnOnlyMigratedCount,
      unmatched: evaluationSummary.newUnmatchedCount,
      obsolete: evaluationSummary.obsoleteCount,
    };
  } catch (error) {
    logger.error(error);
    throw createError({
      statusCode: 400,
      statusMessage: "Error with Migration",
    });
  }
};

async function migrateEvaluation(
  boundaryId: number,
  oldStig: Stig,
  newStig: Stig | null,
  summary: EvaluationMigrationSummary,
): Promise<void> {
  if (newStig && oldStig.id === newStig.id) {
    return;
  }

  if (!newStig) {
    const oldEval = await Evaluation.findOne({
      where: { BoundaryId: boundaryId, StigId: oldStig.id },
    });
    if (oldEval) {
      const obsoleteItems = await EvaluationItem.count({
        where: { EvaluationId: oldEval.id },
      });
      summary.obsoleteCount += obsoleteItems;
    }
    return;
  }

  const oldEvaluation = await Evaluation.findOne({
    where: {
      BoundaryId: boundaryId,
      StigId: oldStig.id,
    },
  });

  let newEvaluation = await Evaluation.findOne({
    where: { BoundaryId: boundaryId, StigId: newStig.id },
  });

  if (!newEvaluation) {
    await createEvaluation(boundaryId, newStig.id);
    newEvaluation = await Evaluation.findOne({
      where: { BoundaryId: boundaryId, StigId: newStig.id },
    });
  }

  if (!newEvaluation) {
    throw new Error(`Failed to create evaluation for STIG ${newStig.id}`);
  }

  if (oldEvaluation) {
    await copyCheckResultsEvaluation(oldEvaluation.id, newEvaluation.id, summary);
  }
}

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
    const results = [...reviewStigs.values()];
    return { results };
  } catch (error) {
    logger.error(error);
    throw createError({
      statusCode: 400,
      statusMessage: "Error with Migration Check",
    });
  }
};

export const findMatch = (check: AssessmentItem, array: AssessmentItem[]) => {
  return array.find((item) => item.StigDatum?.rule_id === check.StigDatum?.rule_id);
};

export type EvalMatchResult = {
  match: EvaluationItem | undefined;
  matchType: "rule" | "vuln" | "none";
};

export const findMatchEval = (
  check: EvaluationItem,
  array: EvaluationItem[],
): EvalMatchResult => {
  const targetRuleId = check.StigDatum?.rule_id;
  const targetVulnNum = check.StigDatum?.vuln_num;

  if (!targetRuleId && !targetVulnNum) {
    return { match: undefined, matchType: "none" };
  }

  const ruleMatch = targetRuleId
    ? array.find((item) => item.StigDatum?.rule_id === targetRuleId)
    : undefined;

  if (ruleMatch) {
    return { match: ruleMatch, matchType: "rule" };
  }

  const vulnMatch = targetVulnNum
    ? array.find((item) => item.StigDatum?.vuln_num === targetVulnNum)
    : undefined;

  if (vulnMatch) {
    return { match: vulnMatch, matchType: "vuln" };
  }

  return { match: undefined, matchType: "none" };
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
