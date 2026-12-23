import { findBoundaryForSummary, summarizeBoundary } from "../../utils/boundarySummary";

export default defineEventHandler(async (event) => {
  const query = getQuery(event);

  if (!query.BoundaryId) {
    throw createError({
      statusCode: 400,
      statusMessage: `BoundaryId required.`,
    });
  }

  const checkResult = await userCheck(event, undefined, query.BoundaryId.toString(), undefined);

  const BoundaryId = parseInt(query.BoundaryId?.toString(), 10);

  if (isNaN(BoundaryId)) {
    throw createError({
      statusCode: 400,
      statusMessage: `Invalid BoundaryId ${query.BoundaryId}`,
    });
  }

  const boundary = await findBoundaryForSummary(BoundaryId, query.BoundaryId.toString());

  if (!checkResult.BoundaryRoleId) {
    throw createError({
      statusCode: 401,
      statusMessage: "Permission Not Granted. Not a member of this Enclave",
    });
  }

  if (query.authOnly) {
    return {
      status: "success",
      code: 200,
      message: "User is Authorized.",
    };
  }

  return summarizeBoundary(boundary);
});
