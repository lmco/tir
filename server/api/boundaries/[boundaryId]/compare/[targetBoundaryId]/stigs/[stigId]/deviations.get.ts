import { findRuleDeviations } from "~/server/utils/boundaryCompare";
import { requireRoleOnBoundaries } from "~/server/utils/boundaryCompareAccess";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { StigComparisonParamsSchema } from "~/server/utils/validation/boundaryCompare";

export default defineEventHandler(async (event) => {
  const { boundaryId, targetBoundaryId, stigId } = parseOrThrow(
    StigComparisonParamsSchema,
    event.context.params ?? {},
    { event, root: "params" },
  );

  await requireRoleOnBoundaries(event, [boundaryId, targetBoundaryId]);

  return findRuleDeviations(boundaryId, targetBoundaryId, stigId);
});
