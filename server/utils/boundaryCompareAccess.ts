import type { H3Event } from "h3";
import { createApiError } from "./apiValidation";

export async function requireRoleOnBoundaries(event: H3Event, boundaryIds: number[]) {
  for (const boundaryId of boundaryIds) {
    const { BoundaryRoleId } = await userCheck(event, undefined, boundaryId);
    if (BoundaryRoleId) continue;
    throw createApiError({
      statusCode: 403,
      code: "FORBIDDEN",
      message: `A role on boundary ${boundaryId} is required.`,
      requestId: event.context.requestId,
    });
  }
}
