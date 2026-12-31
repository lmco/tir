import { Assessment, AssessmentItem } from "../../../db/models";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await userCheck(event, body.SystemId, undefined, undefined);
  if (!checkResult.BoundaryRoleId) {
    throw createError({
      statusCode: 403,
      statusMessage: "Insufficient Permissions.",
    });
  }
  const assessmentQueryResults = await Assessment.findOne({
    where: {
      SystemId: body.SystemId,
      StigId: body.StigId,
    },
  });

  if (assessmentQueryResults && assessmentQueryResults.dataValues.id) {
    const assessment = await AssessmentItem.findAll({
      where: {
        AssessmentId: assessmentQueryResults.dataValues.id,
      },
      attributes: ["status", [sequelize.fn("COUNT", sequelize.col("status")), "count"]],
      group: ["status"],
      // }
    });

    return assessment;
  } else {
    return { error: true, errorMsg: "No Assessments found." };
  }
});
