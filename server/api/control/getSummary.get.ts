import { getControlSummary } from "~/server/utils/controls";

export default defineEventHandler(async (event) => {
  const query = await getQuery(event);

  if (!query.BoundaryId) {
    throw createError({
      statusCode: 404,
      statusMessage: "No Boundary specified",
    });
  }
  if (!query.controlRecordId) {
    throw createError({
      statusCode: 404,
      statusMessage: "No Control Record specified",
    });
  }
  const checkResult = await userCheck(event, undefined, query.BoundaryId.toString(), undefined);
  if (!checkResult.BoundaryRoleId) {
    throw createError({
      statusCode: 403,
      statusMessage: "Insufficient Permissions.",
    });
  }

  const boundaryId = parseInt(query.BoundaryId?.toString(), 10);

  if (isNaN(boundaryId)) {
    throw createError({
      statusCode: 400,
      statusMessage: `Invalid BoundaryId ${query.BoundaryId}`,
    });
  }

  const controlRecordId = Number(query.controlRecordId);

  // 2147483647 is the largest id the integer column holds.
  if (!Number.isInteger(controlRecordId) || controlRecordId < 1 || controlRecordId > 2147483647) {
    throw createError({
      statusCode: 404,
      statusMessage: "Control record not found in this boundary.",
    });
  }

  const results = await getControlSummary(boundaryId, controlRecordId);

  // The SCTM control page cannot render a record without items. That is a record
  // id that does not exist or that belongs to another boundary.
  if (results.length === 0) {
    throw createError({
      statusCode: 404,
      statusMessage: "Control record not found in this boundary.",
    });
  }

  return results;
});
