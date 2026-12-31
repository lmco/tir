import { z } from "zod";
import { compareBoundaries } from "~/server/utils/boundaryCompare";
import { requireRoleOnBoundaries } from "~/server/utils/boundaryCompareAccess";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { BoundaryIdSchema } from "~/server/utils/validation/fields";

const ParamsSchema = z
  .object({
    boundaryId: BoundaryIdSchema,
    targetBoundaryId: BoundaryIdSchema,
  })
  .strict()
  .refine(({ boundaryId, targetBoundaryId }) => boundaryId !== targetBoundaryId, {
    message: "The reference and the target must be different boundaries.",
    path: ["targetBoundaryId"],
  });

export default defineEventHandler(async (event) => {
  const { boundaryId, targetBoundaryId } = parseOrThrow(ParamsSchema, event.context.params ?? {}, {
    event,
    root: "params",
  });

  await requireRoleOnBoundaries(event, [boundaryId, targetBoundaryId]);

  return compareBoundaries(boundaryId, targetBoundaryId);
});
