import { DateTime } from "luxon";
import { Assessment, AssessmentItem } from "~/db/models";
import { StigOverride } from "~/db/models/stigOverride";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);

  if (!body?.systemId || !body.type || !body.stigDatumId || !body.value) {
    throw createError({
      statusCode: 400,
      statusMessage: `systemId, type, stigDatumId, and value are all required.`,
    });
  }

  const systemId = body.systemId;
  const checkResult = await userCheck(event, systemId, undefined, undefined);

  if (!checkResult.BoundaryRoleId) {
    throw createError({
      statusCode: 403,
      statusMessage: "Not a member of the Boundary",
    });
  }
  if (checkResult.BoundaryRoleId === 4) {
    throw createError({
      statusCode: 403,
      statusMessage: "Reviewers are unable to set override locks",
    });
  }

  
  const overrideType = body.type;
  const stigDatumId = body.stigDatumId;
  const overrideValue = body.value;

  const thisAssessment = await Assessment.findOne({
    where: {
      SystemId: systemId,
      succeededByAssessmentId: null,
    },
    include: [
      {
        model: AssessmentItem,
        where: {
          StigDatumId: stigDatumId,
        },
      },
    ]
  })
  
  if (!thisAssessment) {
    throw createError({
      statusCode: 404,
      statusMessage: "No binding found between this SystemId and this StigDatumID",
    });
  }

  const [lockResult, newLock] = await StigOverride.findOrCreate({
    where: {
      type: overrideType,
      StigDatumId: stigDatumId,
      SystemId: systemId,
    },
    defaults: {
      type: overrideType, // typescriddpt doesn't understand type from where would be used
      value: overrideValue,
      creationDate: DateTime.now().toISO(),
      lastUpdate: DateTime.now().toISO(),
    },
  });

  if (!newLock) {
    lockResult.value = overrideValue;
    lockResult.lastUpdate = DateTime.now().toISO();
    await lockResult.save();
  }

  return { success: true };
});
