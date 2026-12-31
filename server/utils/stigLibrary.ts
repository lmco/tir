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
  Milestone,
} from "../../db/models";
import { hashFile } from "./hash";
import { countZipEntry, createZipBudget, zipSizeLimiter, type ZipBudget } from "./zipBudget";
import { createBlankAssessment } from "./assessments";
import { createEvaluation } from "./evaluations";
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
  !check.Milestones?.length;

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
    check.lastUpdate = DateTime.now().toISO();
    await check.save();
  }
}

export type EvaluationMigrationSummary = {
  migratedCount: number;
  vulnOnlyMigratedCount: number;
  newUnmatchedCount: number;
  obsoleteCount: number;
  skippedCount: number;
};

async function copyCheckResultsEvaluation(
  oldEvaluationIds: number[],
  newEvaluation: Evaluation,
  summary: EvaluationMigrationSummary,
): Promise<void> {
  const stigInclude = { model: StigData, attributes: ["vuln_num", "rule_id"] };

  const oldChecks = await EvaluationItem.findAll({
    where: { EvaluationId: { [Op.in]: oldEvaluationIds } },
    include: [
      stigInclude,
      {
        model: Milestone,
        required: false,
      },
    ],
  });

  const evalPriority = new Map(oldEvaluationIds.map((id, idx) => [id, idx]));
  oldChecks.sort(
    (a, b) => (evalPriority.get(a.EvaluationId) ?? 0) - (evalPriority.get(b.EvaluationId) ?? 0),
  );

  const newChecks = await EvaluationItem.findAll({
    where: { EvaluationId: newEvaluation.id },
    include: [
      stigInclude,
      {
        model: Milestone,
        required: false,
      },
    ],
  });

  const byRuleId = new Map<string, EvaluationItem>();
  const byVulnNum = new Map<string, EvaluationItem>();
  for (const oldCheck of oldChecks) {
    const ruleId = oldCheck.StigDatum?.rule_id;
    if (ruleId) {
      const existing = byRuleId.get(ruleId);
      if (!existing || (isUntouchedEval(existing) && !isUntouchedEval(oldCheck))) {
        byRuleId.set(ruleId, oldCheck);
      }
    }
    const vulnNum = oldCheck.StigDatum?.vuln_num;
    if (vulnNum) {
      const existing = byVulnNum.get(vulnNum);
      if (!existing || (isUntouchedEval(existing) && !isUntouchedEval(oldCheck))) {
        byVulnNum.set(vulnNum, oldCheck);
      }
    }
  }

  const newRuleIds = new Set<string>();
  const newVulnNums = new Set<string>();
  for (const check of newChecks) {
    if (check.StigDatum?.rule_id) newRuleIds.add(check.StigDatum.rule_id);
    if (check.StigDatum?.vuln_num) newVulnNums.add(check.StigDatum.vuln_num);
  }

  const MIGRATION_PREFIX = "[THIS EVALUATION HAS BEEN MIGRATED, PLEASE VERIFY ACCURACY]";

  let copiedCount = 0;
  let vulnOnlyCount = 0;
  let unmatchedCount = 0;
  let skippedCount = 0;

  for (const check of newChecks) {
    const targetRuleId = check.StigDatum?.rule_id;
    const targetVulnNum = check.StigDatum?.vuln_num;

    const ruleMatch = targetRuleId ? byRuleId.get(targetRuleId) : undefined;
    const ruleHasContent = ruleMatch ? !isUntouchedEval(ruleMatch) : false;
    const vulnMatch = !ruleHasContent && targetVulnNum ? byVulnNum.get(targetVulnNum) : undefined;
    const vulnHasContent = vulnMatch ? !isUntouchedEval(vulnMatch) : false;

    const useVulnFallback = !ruleHasContent && vulnHasContent;
    const matchingCheck = useVulnFallback ? vulnMatch : ruleMatch ?? vulnMatch;

    if (!matchingCheck) {
      unmatchedCount++;
      continue;
    }

    const isVulnOnlyMatch = useVulnFallback || !ruleMatch;
    const hasContent = !isUntouchedEval(matchingCheck);

    if (!isUntouchedEval(check)) {
      if (hasContent) {
        skippedCount++;
      }
      continue;
    }

    if (!hasContent) {
      continue;
    }

    check.Office_Org = matchingCheck.dataValues.Office_Org;
    check.Resources_Required = matchingCheck.dataValues.Resources_Required;
    check.Scheduled_Completion_Date = matchingCheck.dataValues.Scheduled_Completion_Date;
    check.Milestone_Changes = matchingCheck.dataValues.Milestone_Changes;
    check.Poam_Comments = matchingCheck.dataValues.Poam_Comments;

    if (isVulnOnlyMatch) {
      const existingComment = matchingCheck.dataValues.Poam_Comments?.trim() ?? "";
      if (existingComment) {
        check.Poam_Comments = existingComment.startsWith(MIGRATION_PREFIX)
          ? existingComment
          : `${MIGRATION_PREFIX} ${existingComment}`;
      } else {
        check.Poam_Comments = MIGRATION_PREFIX;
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
    const now = DateTime.now().toISO();
    check.lastUpdate = now;
    const milestones = (matchingCheck.Milestones ?? []).map((milestone) => ({
      EvaluationItemId: check.id,
      item: milestone.item,
      completion_date: milestone.completion_date,
      creationDate: now,
      lastUpdate: now,
    }));
    const copied = await sequelize.transaction(async (transaction) => {
      const current = await EvaluationItem.findByPk(check.id, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const currentMilestones = await Milestone.count({
        where: { EvaluationItemId: check.id },
        transaction,
      });
      if (!current || !isUntouchedEval(current) || currentMilestones > 0) {
        return false;
      }
      await check.save({ transaction });
      await Milestone.bulkCreate(milestones, { transaction });
      return true;
    });

    if (!copied) {
      skippedCount++;
      continue;
    }

    copiedCount++;
    if (isVulnOnlyMatch) {
      vulnOnlyCount++;
    }
  }

  if (copiedCount > 0) {
    newEvaluation.lastUpdate = DateTime.now().toISO();
    await newEvaluation.save();
  }

  const obsoleteKeys = new Set<string>();
  for (const oldCheck of oldChecks) {
    const ruleId = oldCheck.StigDatum?.rule_id;
    const vulnNum = oldCheck.StigDatum?.vuln_num;
    const existsInNew = (ruleId && newRuleIds.has(ruleId)) || (vulnNum && newVulnNums.has(vulnNum));
    if (!existsInNew) {
      obsoleteKeys.add(ruleId ?? vulnNum ?? `id:${oldCheck.id}`);
    }
  }

  summary.migratedCount += copiedCount;
  summary.vulnOnlyMigratedCount += vulnOnlyCount;
  summary.newUnmatchedCount += unmatchedCount;
  summary.obsoleteCount += obsoleteKeys.size;
  summary.skippedCount += skippedCount;
}

async function migrateAssessment(migration: StigMapping): Promise<void> {
  const { system, oldStig, newStig } = migration;
  if (newStig && oldStig.id === newStig.id) {
    return;
  }

  // Before, so a failure partway still leaves a newer lastUpdate. After, so a poll that
  // ran between the two sees the finished change as newer.
  await touchSystem(system.id);
  await dropOrReplaceAssessment(migration);
  await touchSystem(system.id);
}

async function dropOrReplaceAssessment({ system, oldStig, newStig }: StigMapping): Promise<void> {
  const oldAssessment = await Assessment.findOne({
    where: {
      SystemId: system.id,
      StigId: oldStig.id,
      succeededByAssessmentId: { [Op.is]: null },
    },
  });

  if (!newStig) {
    if (oldAssessment) {
      await Assessment.destroy({
        where: { SystemId: system.id, StigId: oldStig.id },
      });
    }
    await system.removeStig(oldStig);
    return;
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

  if (oldAssessment) {
    await copyCheckResults(oldAssessment.id, newAssessment.id);
  }

  await sequelize.transaction(async (transaction) => {
    await system.addStig(newStig, { transaction });
    await system.removeStig(oldStig, { transaction });
    if (!oldAssessment) return;
    oldAssessment.succeededByAssessmentId = newAssessment.id;
    oldAssessment.lastUpdate = DateTime.now().toISO();
    await oldAssessment.save({ transaction });
  });
}

const activeBoundaryMigrations = new Set<number>();

export const migrateBoundary = async (
  requestedBoundaryId: number | string,
  newStigLibraryId: number,
): Promise<{
  results: string;
  migrated: number;
  vulnOnly: number;
  unmatched: number;
  obsolete: number;
  skipped: number;
}> => {
  const boundaryId = Number(requestedBoundaryId);
  if (!Number.isInteger(boundaryId)) {
    throw createError({ statusCode: 400, statusMessage: "BoundaryId must be a whole number." });
  }
  if (activeBoundaryMigrations.has(boundaryId)) {
    throw createError({
      statusCode: 409,
      statusMessage: "A STIG library migration is already in progress for this boundary.",
    });
  }

  activeBoundaryMigrations.add(boundaryId);
  try {
    const mappings = await resolveBoundaryStigMappings(boundaryId, newStigLibraryId);
    const evaluationSummary: EvaluationMigrationSummary = {
      migratedCount: 0,
      vulnOnlyMigratedCount: 0,
      newUnmatchedCount: 0,
      obsoleteCount: 0,
      skippedCount: 0,
    };

    const mappingsByTarget = new Map<string, StigMapping[]>();
    for (const mapping of mappings) {
      if (mapping.newStig && mapping.oldStig.id === mapping.newStig.id) continue;
      const key = mapping.newStig
        ? `target:${mapping.newStig.id}`
        : `removed:${mapping.oldStig.id}`;
      const group = mappingsByTarget.get(key) ?? [];
      group.push(mapping);
      mappingsByTarget.set(key, group);
    }

    for (const stigMappings of mappingsByTarget.values()) {
      const first = stigMappings[0];
      if (!first) continue;
      const { newStig } = first;

      const uniqueOldStigs = new Map<number, Stig>();
      for (const m of stigMappings) {
        uniqueOldStigs.set(m.oldStig.id, m.oldStig);
      }

      const sortedOldStigs = [...uniqueOldStigs.values()].sort((a, b) => {
        const verDiff = Number(b.version) - Number(a.version);
        if (verDiff !== 0) return verDiff;
        return Number(b.stigRelease) - Number(a.stigRelease);
      });

      await migrateEvaluation(boundaryId, sortedOldStigs, newStig, evaluationSummary);

      for (const migration of stigMappings) {
        await migrateAssessment(migration);
      }
    }

    return {
      results: "Success",
      migrated: evaluationSummary.migratedCount,
      vulnOnly: evaluationSummary.vulnOnlyMigratedCount,
      unmatched: evaluationSummary.newUnmatchedCount,
      obsolete: evaluationSummary.obsoleteCount,
      skipped: evaluationSummary.skippedCount,
    };
  } catch (error) {
    logger.error(error);
    if (error && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    throw createError({
      statusCode: 400,
      statusMessage: "Error with Migration",
    });
  } finally {
    activeBoundaryMigrations.delete(boundaryId);
  }
};

async function migrateEvaluation(
  boundaryId: number,
  oldStigs: Stig[],
  newStig: Stig | null,
  summary: EvaluationMigrationSummary,
): Promise<void> {
  if (!newStig) {
    const oldStigIds = oldStigs.map((s) => s.id);
    if (oldStigIds.length === 0) return;

    const oldEvals = await Evaluation.findAll({
      where: {
        BoundaryId: boundaryId,
        StigId: { [Op.in]: oldStigIds },
      },
      attributes: ["id"],
    });

    const oldEvalIds = oldEvals.map((e) => e.id);
    if (oldEvalIds.length === 0) return;

    const oldItems = await EvaluationItem.findAll({
      where: { EvaluationId: { [Op.in]: oldEvalIds } },
      attributes: ["id"],
      include: [{ model: StigData, attributes: ["vuln_num", "rule_id"] }],
    });

    const obsoleteKeys = new Set<string>();
    for (const item of oldItems) {
      obsoleteKeys.add(item.StigDatum?.rule_id ?? item.StigDatum?.vuln_num ?? `id:${item.id}`);
    }
    summary.obsoleteCount += obsoleteKeys.size;
    return;
  }

  const oldEvaluationIds: number[] = [];
  for (const oldStig of oldStigs) {
    if (oldStig.id === newStig.id) continue;
    const oldEval = await Evaluation.findOne({
      where: { BoundaryId: boundaryId, StigId: oldStig.id },
    });
    if (oldEval) {
      oldEvaluationIds.push(oldEval.id);
    }
  }

  let newEvaluation = await Evaluation.findOne({
    where: { BoundaryId: boundaryId, StigId: newStig.id },
  });
  const createdEvaluation = !newEvaluation;

  if (!newEvaluation) {
    await createEvaluation(boundaryId, newStig.id);
    newEvaluation = await Evaluation.findOne({
      where: { BoundaryId: boundaryId, StigId: newStig.id },
    });
  }

  if (!newEvaluation) {
    throw new Error(`Failed to create evaluation for STIG ${newStig.id}`);
  }

  if (oldEvaluationIds.length > 0) {
    await copyCheckResultsEvaluation(oldEvaluationIds, newEvaluation, summary);
    return;
  }

  if (createdEvaluation) {
    summary.newUnmatchedCount += await EvaluationItem.count({
      where: { EvaluationId: newEvaluation.id },
    });
  }
}

export const checkBoundary = async (
  boundaryId: number,
  newStigLibraryId: number,
): Promise<{ results: { stigid: string; version: string }[] }> => {
  try {
    const mappings = await resolveBoundaryStigMappings(boundaryId, newStigLibraryId);
    const reviewStigs = new Map<number, { stigid: string; version: string }>();
    for (const { oldStig, newStig } of mappings) {
      if (newStig) continue;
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

const extractEntryToFile = (
  zipfile: ZipFile,
  entry: Entry,
  destination: string,
  zipBudget: ZipBudget,
): Promise<void> => {
  countZipEntry(zipBudget, entry.uncompressedSize);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  return new Promise((resolve, reject) => {
    zipfile.openReadStream(entry, (err, stream) => {
      if (err || !stream) {
        reject(err ?? new Error("Unable to read ZIP entry"));
        return;
      }
      pipeline(stream, zipSizeLimiter(zipBudget), fs.createWriteStream(destination))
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
  const zipBudget = createZipBudget();

  try {
    const mainZip = await openZip(sourceZip);
    try {
      let packageIndex = 0;

      await forEachZipEntry(mainZip, async (entry) => {
        if (entry.fileName.endsWith("/")) {
          countZipEntry(zipBudget, 0);
          return;
        }
        if (path.extname(entry.fileName).toLowerCase() !== ".zip") {
          countZipEntry(zipBudget, 0);
          return;
        }

        const name = path.basename(entry.fileName);
        const classification = classificationFromPackageName(name);

        if (!classification) {
          countZipEntry(zipBudget, 0);
          skippedPackages.push(name);
          return;
        }

        const packageFolder = `package-${packageIndex++}`;
        const packageDir = safeJoin(temporaryExtraction, packageFolder);
        const xmlDirectory = safeJoin(outputDirectory, packageFolder);
        const nestedZipPath = safeJoin(packageDir, name);
        await extractEntryToFile(mainZip, entry, nestedZipPath, zipBudget);

        const nestedZip = await openZip(nestedZipPath);
        try {
          await forEachZipEntry(nestedZip, async (nestedEntry) => {
            if (nestedEntry.fileName.endsWith("/")) {
              countZipEntry(zipBudget, 0);
              return;
            }
            if (path.extname(nestedEntry.fileName).toLowerCase() !== ".xml") {
              countZipEntry(zipBudget, 0);
              return;
            }

            const destination = safeJoin(xmlDirectory, nestedEntry.fileName);
            await extractEntryToFile(nestedZip, nestedEntry, destination, zipBudget);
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
