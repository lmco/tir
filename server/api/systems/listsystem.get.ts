import { Assessment, AssessmentItem, System } from "../../../db/models";
import { StigOverride } from "~/db/models/stigOverride";

const MAX_POSTGRES_INTEGER = 2147483647;

async function rolledUpLastUpdate(system: System) {
  const [assessments, overrides] = await Promise.all([
    Assessment.findAll({
      where: { SystemId: system.id, succeededByAssessmentId: null },
      attributes: ["id", "lastUpdate"],
      raw: true,
    }),
    StigOverride.findAll({
      where: { SystemId: system.id },
      attributes: ["lastUpdate"],
      raw: true,
    }),
  ]);

  const items = await AssessmentItem.findAll({
    where: { AssessmentId: assessments.map((assessment) => assessment.id) },
    attributes: ["lastUpdate"],
    raw: true,
  });

  const timestamps = [system, ...assessments, ...items, ...overrides].map((row) => row.lastUpdate);
  return latestByInstant(timestamps) ?? system.lastUpdate;
}

export default defineEventHandler(async (event) => {
  const query = getQuery(event);
  const rawSystemId = query.SystemId?.toString();

  if (!rawSystemId) {
    throw createError({
      statusCode: 400,
      statusMessage: `SystemId required.`,
    });
  }
  const systemId = Number(rawSystemId);
  if (!/^\d+$/.test(rawSystemId) || systemId > MAX_POSTGRES_INTEGER) {
    throw createError({
      statusCode: 400,
      statusMessage: `Invalid SystemId ${rawSystemId}`,
    });
  }

  // userCheck answers 401 for an unknown system, so the 404 is decided here, after it
  // has confirmed the session.
  const system = await System.findByPk(systemId);
  const checkResult = await userCheck(event, undefined, system?.BoundaryId, undefined);

  if (!system) {
    throw createError({
      statusCode: 404,
      statusMessage: `System ${rawSystemId} not found.`,
    });
  }
  if (!checkResult.BoundaryRoleId) {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }
  if (query.RollupUpdate?.toString() !== "true") return system;

  return { ...system.toJSON(), lastUpdate: await rolledUpLastUpdate(system) };
});
