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

  // An id that is not a whole number cannot name a record, so it gets the same answer
  // as an unknown id instead of reaching the query.
  const controlRecordId = Number(query.controlRecordId);

  if (!Number.isInteger(controlRecordId)) {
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
