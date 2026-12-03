import * as fs from "fs";
import * as path from "path";
import AdmZip from "adm-zip";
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

type EvaluationMigration = {
  system: System;
  evaluation: Evaluation;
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
    // Reads active Stig_Systems links before any mutations happen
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

async function* currentEvaluations(
  boundaryId: number,
  newStigLibraryId: number,
): AsyncGenerator<EvaluationMigration> {
  const boundarySystems = await System.findAll({ where: { BoundaryId: boundaryId } });
  for (const system of boundarySystems) {
    const evaluations = await Evaluation.findAll({
      where: {
        BoundaryId: boundaryId,
      },
      include: [
        {
          model: Boundary,
          attributes: [],
          required: true,
          include: [
            {
              model: System,
              attributes: [],
              required: true,
              where: { id: system.id },
              include: [
                {
                  model: Stig,
                  attributes: [],
                  through: { attributes: [] },
                  where: { id: { [Op.col]: "Evaluation.StigId" } },
                  required: true,
                },
              ],
            },
          ],
        },
      ],
    });
    for (const evaluation of evaluations) {
      const currentStig = await Stig.findOne({ where: { id: evaluation.StigId } });
      const newStig = await findStigByStigId(currentStig.stigid, newStigLibraryId);
      yield { system, evaluation, currentStig, newStig };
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
  isEmpty(check.Recommendations);

async function copyCheckResults(oldAssessmentId: number, newAssessmentId: number): Promise<void> {
  console.log(`[MIGRATE:COPY_CHECK] Starting`);

  const include = [{ model: StigData, attributes: ["vuln_num", "rule_id"] }];
  const oldChecks = await AssessmentItem.findAll({
    where: { AssessmentId: oldAssessmentId },
    include,
  });
  const newChecks = await AssessmentItem.findAll({
    where: { AssessmentId: newAssessmentId },
    include,
  });

  console.log(
    `[MIGRATE:ASSESSMENT_CHECKS] Copying checks oldAssessmentId=${oldAssessmentId} (${oldChecks.length} items) -> ` +
      `newAssessmentId=${newAssessmentId} (${newChecks.length} items)`,
  );

  let copiedCount = 0;
  let unmatchedCount = 0;
  let skippedTouchedCount = 0;

  for (const check of newChecks) {
    const matchingCheck = findMatch(check, oldChecks);
    if (!matchingCheck) {
      unmatchedCount++;
      continue;
    }
    if (!isUntouched(check)) {
      skippedTouchedCount++;
      console.log(
        `[MIGRATE:ASSESSMENT_CHECKS]   SKIPPED (target already touched) rule_id=${check.StigDatum?.rule_id} ` +
          `targetStatus=${check.status} oldStatus=${matchingCheck.status}`,
      );
      continue;
    }

    const hadNonDefaultData =
      matchingCheck.status !== "Not_Reviewed" ||
      Boolean(matchingCheck.comments) ||
      Boolean(matchingCheck.finding_details) ||
      Boolean(matchingCheck.severityOverride);

    check.status = matchingCheck.status;
    check.comments = matchingCheck.comments;
    check.finding_details = matchingCheck.finding_details;
    check.severityOverride = matchingCheck.severityOverride;
    check.severityOverrideJustification = matchingCheck.severityOverrideJustification;
    check.AssessmentId = newAssessmentId;
    await check.save();
    copiedCount++;

    if (hadNonDefaultData) {
      console.log(
        `[MIGRATE:ASSESSMENT_CHECKS]   COPIED rule_id=${check.StigDatum?.rule_id} (${check.StigDatum?.vuln_num}) ` +
          `status=${check.status} hasComments=${Boolean(check.comments)} hasDetails=${Boolean(check.finding_details)}`,
      );
    }
  }

  console.log(
    `[MIGRATE:ASSESSMENT_CHECKS] Summary oldAssessmentId=${oldAssessmentId} -> newAssessmentId=${newAssessmentId}: ` +
      `copied=${copiedCount}, unmatched=${unmatchedCount}, skippedAlreadyTouched=${skippedTouchedCount}`,
  );
}

export type EvaluationMigrationSummary = {
  migratedCount: number;         // Evaluation items with non-empty data copied over
  vulnOnlyMigratedCount: number; // Migrated items with data matched only by vuln_num (rule_id changed)
  newUnmatchedCount: number;     // New evaluation items with no matching old item
  obsoleteCount: number;         // Old evaluation items with no match in the new STIG
};

async function copyCheckResultsEvaluation(
  oldEvaluationId: number,
  newEvaluationId: number,
  summary: EvaluationMigrationSummary,
): Promise<void> {
  console.log("[MIGRATE:COPY_CHECK_EVAL] Starting old ID", oldEvaluationId, "to new ID", newEvaluationId);
  const include = [{ model: StigData, attributes: ["vuln_num", "rule_id"] }];
  const oldChecks = await EvaluationItem.findAll({
    where: { EvaluationId: oldEvaluationId },
    include,
  });
  const newChecks = await EvaluationItem.findAll({
    where: { EvaluationId: newEvaluationId },
    include,
  });
  console.log("Trying to migrate old id", oldEvaluationId, "to new id", newEvaluationId);

  const MIGRATION_PREFIX = "[THIS EVALUATION HAS BEEN MIGRATED, PLEASE VERIFY ACCURACY]";
  const matchedOldCheckIds = new Set<number>();

  let copiedCount = 0;
  let vulnOnlyCount = 0;
  let unmatchedCount = 0;
  let skippedTouchedCount = 0;

  for (const check of newChecks) {
    const { match: matchingCheck, matchType } = findMatchEval(check, oldChecks);
    if (!matchingCheck || matchType === "none") {
      unmatchedCount++;
      continue;
    } else if (matchingCheck.id == 1) {
      console.log("Found matchingCheck", matchingCheck);
      console.log("Matching check has poam comments", matchingCheck.dataValues.Poam_Comments);
    }

    // Track that this old item still exists in the new STIG (not obsolete)
    matchedOldCheckIds.add(matchingCheck.id);

    if (!isUntouchedEval(check)) {
      skippedTouchedCount++;
      if (matchingCheck.id == 1) {
        console.log(
          `[MIGRATE:EVAL_CHECKS]   SKIPPED (target eval item touched) id=${check.id} StigDatumId=${check.StigDatumId} ` +
            `vuln_num=${check.StigDatum?.vuln_num}`,
        );
      }
      continue;
    }

    const hasContent = !isUntouchedEval(matchingCheck);

    check.Office_Org = matchingCheck.dataValues.Office_Org;
    check.Resources_Required = matchingCheck.dataValues.Resources_Required;
    check.Scheduled_Completion_Date = matchingCheck.dataValues.Scheduled_Completion_Date;
    check.Milestone_Changes = matchingCheck.dataValues.Milestone_Changes;

    // Prefix Poam_Comments when matched only by vuln_num
    check.Poam_Comments = matchingCheck.dataValues.Poam_Comments;
    if (matchType === "vuln") {
      console.log(
        "## Updating Poam_Comments for Eval ID",
        check.id,
        "with migration prefix since matched only by vuln_num",
        "Poam Comments from matching id",
        matchingCheck.id,
        "found are",
        matchingCheck.dataValues.Poam_Comments,
      );
      if (
        matchingCheck.dataValues.Poam_Comments &&
        matchingCheck.dataValues.Poam_Comments.trim() !== ""
      ) {
        const existingComment = matchingCheck.dataValues.Poam_Comments?.trim();
        if (existingComment) {
          check.Poam_Comments = existingComment;

          if (!existingComment.startsWith(MIGRATION_PREFIX)) {
            check.Poam_Comments = `${MIGRATION_PREFIX} ${existingComment}`;
          }
        }
      }

      if (hasContent) {
        vulnOnlyCount++;
      }
      console.log("Using migration prefix for Eval ID", check.id, "since matched only by vuln_num");
    }

    check.Mitigations = matchingCheck.dataValues.Mitigations;
    check.Severity = matchingCheck.dataValues.Severity;
    check.Relevance_of_Threat = matchingCheck.dataValues.Relevance_of_Threat;
    check.Likelihood = matchingCheck.dataValues.Likelihood;
    check.Impact = matchingCheck.dataValues.Impact;
    check.Impact_Description = matchingCheck.dataValues.Impact_Description;
    check.Residual_Risk_Level = matchingCheck.dataValues.Residual_Risk_Level;
    check.Recommendations = matchingCheck.dataValues.Recommendations;
    check.EvaluationId = newEvaluationId;
    await check.save();

    if (hasContent) {
      copiedCount++;
    }
  }

  // Any old evaluation item that wasn't matched to a new item is now obsolete
  const obsoleteCount = oldChecks.filter((oldCheck) => !matchedOldCheckIds.has(oldCheck.id)).length;

  summary.migratedCount += copiedCount;
  summary.vulnOnlyMigratedCount += vulnOnlyCount;
  summary.newUnmatchedCount += unmatchedCount;
  summary.obsoleteCount += obsoleteCount;

  console.log(
    `[MIGRATE:EVAL_CHECKS] Summary oldEvaluationId=${oldEvaluationId} -> newEvaluationId=${newEvaluationId}: ` +
      `migrated=${copiedCount} (vulnOnly=${vulnOnlyCount}), newUnmatched=${unmatchedCount}, ` +
      `obsolete=${obsoleteCount}, skippedAlreadyTouched=${skippedTouchedCount}`,
  );
}

async function migrateAssessment(
  system: System,
  oldStig: Stig,
  newStig: Stig | null,
): Promise<void> {
  console.log(
    `[MIGRATE:ASSESSMENT] Start systemId=${system.id} oldStigId=${oldStig.id} (${oldStig.stigid}) -> ` +
      `newStigId=${newStig?.id ?? "NULL"}`,
  );

  if (newStig && oldStig.id === newStig.id) {
    console.log(`[MIGRATE:ASSESSMENT]   No-op: oldStig.id === newStig.id (${oldStig.id})`);
    return;
  }

  if (!newStig) {
    const deletedCount = await Assessment.destroy({
      where: { SystemId: system.id, StigId: oldStig.id },
    });
    console.log(
      `[MIGRATE:ASSESSMENT]   DESTROYED ${deletedCount} assessment(s) for systemId=${system.id}, oldStigId=${oldStig.id} (no target STIG)`,
    );
    return;
  }

  const oldAssessment = await Assessment.findOne({
    where: {
      SystemId: system.id,
      StigId: oldStig.id,
      succeededByAssessmentId: { [Op.is]: null },
    },
  });
  if (!oldAssessment) {
    console.log(
      `[MIGRATE:ASSESSMENT]   No active oldAssessment found for systemId=${system.id}, oldStigId=${oldStig.id}; skipping`,
    );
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

  console.log(
    `[MIGRATE:ASSESSMENT]   Target newAssessmentId=${newAssessment.id} ` +
      `(${existingNewAssessment ? "EXISTING" : "CREATED_BLANK"}) for systemId=${system.id}, newStigId=${newStig.id}`,
  );

  await copyCheckResults(oldAssessment.id, newAssessment.id);
  oldAssessment.succeededByAssessmentId = newAssessment.id;
  await oldAssessment.save();

  console.log(
    `[MIGRATE:ASSESSMENT]   Completed: oldAssessmentId=${oldAssessment.id} marked succeededByAssessmentId=${newAssessment.id}`,
  );
}

export const migrateBoundary = async (
  boundaryId: number,
  newStigLibraryId: number,
): Promise<{ results: string, migrated: number, vulnOnly: number, unmatched: number, obsolete: number }> => {
  console.log(
    `==================== [MIGRATE:START] boundaryId=${boundaryId} -> newStigLibraryId=${newStigLibraryId} ====================`,
  );

  try {
    // 1. Snapshot all active (system, oldStig -> newStig) mappings upfront
    const mappings = await resolveBoundaryStigMappings(boundaryId, newStigLibraryId);

    // 2. Migrate per-system Assessments
    console.log(`[MIGRATE:PHASE_2] Migrating per-system Assessments (${mappings.length} mapping(s))...`);
    for (const { system, oldStig, newStig } of mappings) {
      if (newStig && oldStig.id === newStig.id) continue;
      await migrateAssessment(system, oldStig, newStig);
    }

    console.log(`[MIGRATE:PHASE_3] Starting`);

    const evaluationSummary: EvaluationMigrationSummary = {
      migratedCount: 0,
      vulnOnlyMigratedCount: 0,
      newUnmatchedCount: 0,
      obsoleteCount: 0,
    };

    // 3. Migrate per-boundary Evaluations (deduplicated by oldStig.id)
    const uniqueBoundaryStigs = new Map<number, { oldStig: Stig; newStig: Stig | null }>();
    for (const { oldStig, newStig } of mappings) {
      uniqueBoundaryStigs.set(oldStig.id, { oldStig, newStig });
    }
    console.log(
      `[MIGRATE:PHASE_3] Migrating per-boundary Evaluations (${uniqueBoundaryStigs.size} unique STIG(s))...`,
    );

    for (const { oldStig, newStig } of uniqueBoundaryStigs.values()) {
      if (newStig && oldStig.id === newStig.id) continue;
      await migrateEvaluation(boundaryId, oldStig, newStig, evaluationSummary);
    }

    // 4. Wipe old Stig_Systems links and attach new ones once migrations succeed
    console.log(`[MIGRATE:PHASE_4] Swapping Stig_Systems join table links...`);
    for (const { system, oldStig, newStig } of mappings) {
      if (newStig && oldStig.id === newStig.id) continue;
      if (newStig) {
        await system.addStig(newStig);
        console.log(`[MIGRATE:PHASE_4]   System ${system.id}: ATTACHED newStigId=${newStig.id} (${newStig.stigid})`);
      }
      await system.removeStig(oldStig);
      console.log(`[MIGRATE:PHASE_4]   System ${system.id}: REMOVED oldStigId=${oldStig.id} (${oldStig.stigid})`);
    }

    console.log(
      `==================== [MIGRATE:SUCCESS] boundaryId=${boundaryId} -> newStigLibraryId=${newStigLibraryId} ====================`,
    );

    console.log(evaluationSummary)
    return { results: "Success", migrated: evaluationSummary.migratedCount, vulnOnly: evaluationSummary.vulnOnlyMigratedCount, unmatched: evaluationSummary.newUnmatchedCount, obsolete: evaluationSummary.obsoleteCount };
  } catch (error) {
    console.error(`[MIGRATE:FAILED] boundaryId=${boundaryId} -> newStigLibraryId=${newStigLibraryId}`, error);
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
  console.log(
    `[MIGRATE:EVALUATION] Start boundaryId=${boundaryId} oldStigId=${oldStig.id} (${oldStig.stigid}) -> ` +
      `newStigId=${newStig?.id ?? "NULL"}`,
  );

  if (newStig && oldStig.id === newStig.id) {
    console.log(`[MIGRATE:EVALUATION]   No-op: oldStig.id === newStig.id (${oldStig.id})`);
    return;
  }

  if (!newStig) {
    // Entire STIG removed in target library: count all its old evaluation items as obsolete
    const oldEval = await Evaluation.findOne({
      where: { BoundaryId: boundaryId, StigId: oldStig.id },
    });
    if (oldEval) {
      const obsoleteItems = await EvaluationItem.count({
        where: { EvaluationId: oldEval.id },
      });
      summary.obsoleteCount += obsoleteItems;
    }
    await Evaluation.destroy({ where: { BoundaryId: boundaryId, StigId: oldStig.id } });
    return;
  }

  const oldEvaluation = await Evaluation.findOne({
    where: {
      BoundaryId: boundaryId,
      StigId: oldStig.id,
    },
  });
  if (!oldEvaluation) {
    console.log(
      `[MIGRATE:EVALUATION]   No oldEvaluation found for boundaryId=${boundaryId}, oldStigId=${oldStig.id}; skipping`,
    );
    return;
  }

  const existingNewEvaluation = await Evaluation.findOne({
    where: {
      BoundaryId: boundaryId,
      StigId: newStig.id,
    },
  });

  const newEvaluation =
    existingNewEvaluation ?? (await createEvaluation(boundaryId, newStig.id));

  let newEvaluationId = newEvaluation?.id

  // if we just created a new evaluation, get the evaluation ID
  if (!newEvaluationId) {
    console.log("WE CREATED THIS!", newEvaluation)
    const createdEvaluation = await Evaluation.findOne({
      where: {
        BoundaryId: boundaryId,
        StigId: newStig.id,
      },
    });
    newEvaluationId = createdEvaluation.id
  }

  console.log(
    `[MIGRATE:EVALUATION]   Target newEvaluationId=${newEvaluationId} ` +
      `(${existingNewEvaluation ? "EXISTING" : "CREATED_NEW"}) for boundaryId=${boundaryId}, newStigId=${newStig.id}`,
  );

  await copyCheckResultsEvaluation(oldEvaluation.id, newEvaluationId, summary);

  console.log(
    `[MIGRATE:EVALUATION]   Completed: oldEvaluationId=${oldEvaluation.id} -> newEvaluationId=${newEvaluationId}`,
  );
}

export const checkBoundary = async (
  boundaryId: number,
  newStigLibraryId: number,
): Promise<{ results: { stigid: string; version: string }[] }> => {
  console.log(
    `[MIGRATE:CHECK] Checking boundaryId=${boundaryId} against newStigLibraryId=${newStigLibraryId}`,
  );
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
    console.log(
      `[MIGRATE:CHECK] Found ${results.length} STIG(s) without a match in library ${newStigLibraryId}:`,
      results,
    );
    return { results };
  } catch (error) {
    console.error(`[MIGRATE:CHECK] Error checking boundaryId=${boundaryId}`, error);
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
    // console.log(
    //   `[MIGRATE:FIND_MATCH_EVAL] MATCHED_BY_RULE newEvalItemId=${check.id} -> oldEvalItemId=${ruleMatch.id} ` +
    //     `rule_id=${targetRuleId} (newStigDatumId=${check.StigDatumId}, oldStigDatumId=${ruleMatch.StigDatumId})`,
    // );
    return { match: ruleMatch, matchType: "rule" };
  }

  const vulnMatch = targetVulnNum
    ? array.find((item) => item.StigDatum?.vuln_num === targetVulnNum)
    : undefined;

  if (vulnMatch) {
    // console.log(
    //   `[MIGRATE:FIND_MATCH_EVAL] MATCHED_BY_VULN newEvalItemId=${check.id} -> oldEvalItemId=${vulnMatch.id} ` +
    //     `vuln_num=${targetVulnNum} (newRuleId=${targetRuleId}, oldRuleId=${vulnMatch.StigDatum?.rule_id})`,
    // );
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
  const { xmlFiles, importedPackages, skippedPackages } = extractLibrary(sourceZip, outputDirPath);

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

const extractLibrary = (sourceZip: string, outputDirectory: string): ExtractedLibrary => {
  const temporaryExtraction = path.join(outputDirectory, "tempExtraction");
  const mainZip = new AdmZip(sourceZip);
  const xmlFiles: string[] = [];
  const importedPackages: { name: string; classification: Classification }[] = [];
  const skippedPackages: string[] = [];
  fs.mkdirSync(temporaryExtraction);
  mainZip.extractAllTo(temporaryExtraction, true);

  fs.readdirSync(temporaryExtraction).forEach((nestedFile) => {
    if (path.extname(nestedFile) !== ".zip") return;

    const classification = classificationFromPackageName(nestedFile);
    if (!classification) {
      skippedPackages.push(nestedFile);
      return;
    }

    const nestedZip = new AdmZip(path.join(temporaryExtraction, nestedFile));
    nestedZip.getEntries().forEach((entry) => {
      if (path.extname(entry.name) !== ".xml") return;
      nestedZip.extractEntryTo(entry, outputDirectory, false, true);
      xmlFiles.push(path.join(outputDirectory, path.basename(entry.entryName)));
    });
    importedPackages.push({ name: nestedFile, classification });
  });

  fs.rmSync(temporaryExtraction, { recursive: true });

  return { xmlFiles, importedPackages, skippedPackages };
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
