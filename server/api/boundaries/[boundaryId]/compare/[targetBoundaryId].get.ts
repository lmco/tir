import { compareBoundaries } from "~/server/utils/boundaryCompare";
import { requireRoleOnBoundaries } from "~/server/utils/boundaryCompareAccess";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { ComparisonParamsSchema } from "~/server/utils/validation/boundaryCompare";

export default defineEventHandler(async (event) => {
  const { boundaryId, targetBoundaryId } = parseOrThrow(
    ComparisonParamsSchema,
    event.context.params ?? {},
    { event, root: "params" },
  );

  await requireRoleOnBoundaries(event, [boundaryId, targetBoundaryId]);

  return compareBoundaries(boundaryId, targetBoundaryId);
});
