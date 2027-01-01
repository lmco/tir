import { z } from "zod";
import { BoundaryIdSchema, StigIdSchema } from "./fields";

const comparedBoundaries = { boundaryId: BoundaryIdSchema, targetBoundaryId: BoundaryIdSchema };

const areDifferent = (ids: { boundaryId: number; targetBoundaryId: number }) =>
  ids.boundaryId !== ids.targetBoundaryId;

const sameBoundaryIssue = {
  message: "The reference and the target must be different boundaries.",
  path: ["targetBoundaryId"],
};

export const ComparisonParamsSchema = z
  .object(comparedBoundaries)
  .strict()
  .refine(areDifferent, sameBoundaryIssue);

export const StigComparisonParamsSchema = z
  .object({ ...comparedBoundaries, stigId: StigIdSchema })
  .strict()
  .refine(areDifferent, sameBoundaryIssue);
