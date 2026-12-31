/* eslint-disable camelcase */
import { DateTime } from "luxon";
import { Evaluation, EvaluationItem, Milestone, NessusPlugin_Boundary } from "../../../db/models";

const EDITABLE_FIELDS = [
  "Office_Org",
  "Resources_Required",
  "Scheduled_Completion_Date",
  "Milestone_Changes",
  "Poam_Comments",
  "Mitigations",
  "Severity",
  "Relevance_of_Threat",
  "Likelihood",
  "Impact",
  "Impact_Description",
  "Residual_Risk_Level",
  "Recommendations",
] as const;

// STIG items hang off an Evaluation; Nessus items are reached through NessusPlugin_Boundary.
async function boundaryOfItem(evaluationItem: EvaluationItem): Promise<number | null> {
  if (evaluationItem.Evaluation) return evaluationItem.Evaluation.BoundaryId;
  const pluginBoundary = await NessusPlugin_Boundary.findOne({
    where: { EvaluationItemId: evaluationItem.id },
    attributes: ["BoundaryId"],
  });
  return pluginBoundary ? Number(pluginBoundary.get("BoundaryId")) : null;
}

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  body.lastUpdate = DateTime.now().toISO();
  const checkResult = await userCheck(event, undefined, body.BoundaryId, undefined);

  if (!checkResult.BoundaryRoleId) {
    throw createError({
      statusCode: 401,
      statusMessage: "Not a Member of this Boundary",
    });
  }
  if (checkResult.BoundaryRoleId === 4) {
    throw createError({
      statusCode: 401,
      statusMessage: "Reviewers are unable to Edit Evaluations",
    });
  }

  const evaluationItem = await EvaluationItem.findByPk(body.id, {
    include: [{ model: Milestone }, { model: Evaluation }],
  });
  if (!evaluationItem) {
    return { error: true, errorMsg: `Evaluation Item: ${body.id} not found.` };
  }
  const itemBoundaryId = await boundaryOfItem(evaluationItem);
  if (itemBoundaryId !== Number(body.BoundaryId)) {
    throw createError({
      statusCode: 403,
      statusMessage: "Insufficient Permissions.",
    });
  }

  const milestoneArray = [];
  const previousMilestones = evaluationItem.previous("Milestones");

  for (let i = 0; i < previousMilestones.length; i++) {
    milestoneArray.push(previousMilestones[i].dataValues.id);
  }

  for (let i = 0; i < body.Milestone.length; i++) {
    if (!body.Milestone_Completion_Dte[i] || !body.Milestone[i]) {
      throw createError({
        statusCode: 401,
        statusMessage: "Please provide text and a completion date for your milestones",
      });
    }
    const milestone = await Milestone.findOrCreate({
      where: {
        item: body.Milestone[i],
        completion_date: body.Milestone_Completion_Dte[i],
        EvaluationItemId: body.id,
      },
    });
    const mID = milestone[0].dataValues.id;

    if (milestoneArray.findIndex((o) => o === mID) !== -1) {
      milestoneArray.splice(
        milestoneArray.findIndex((o) => o === mID),
        1,
      );
    }
  }
  for (let i = 0; i < milestoneArray.length; i++) {
    const milestone = await Milestone.findByPk(milestoneArray[i]);
    await milestone?.destroy();
  }

  for (const field of EDITABLE_FIELDS) {
    if (Object.hasOwn(body, field)) {
      evaluationItem.setDataValue(field, body[field]);
    }
  }
  evaluationItem.setDataValue("lastUpdate", body.lastUpdate);
  if (evaluationItem.Evaluation) {
    evaluationItem.Evaluation.setDataValue("lastUpdate", body.lastUpdate);
    await evaluationItem.Evaluation.save();
  }
  await evaluationItem.save();
  return { error: false };
});
