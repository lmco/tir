/* eslint-disable camelcase */
import { z } from "zod";
import { Boundary_Stig } from "~/db/models";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { BOUNDARY_MEMBERS, requireBoundaryRole } from "~/server/utils/permissionCheck";
import { supplementalStigIncludes, supplementalStigView } from "~/server/utils/supplementalStigs";
import { BoundaryIdSchema } from "~/server/utils/validation/fields";

const ParamsSchema = z.object({ boundaryId: BoundaryIdSchema }).strict();

export default defineEventHandler(async (event) => {
  const { boundaryId } = parseOrThrow(ParamsSchema, event.context.params ?? {}, {
    event,
    root: "params",
  });
  await requireBoundaryRole(
    event,
    boundaryId,
    BOUNDARY_MEMBERS,
    "Only a member of this boundary can list its supplemental STIGs.",
  );

  const attachments = await Boundary_Stig.findAll({
    where: { BoundaryId: boundaryId },
    include: supplementalStigIncludes,
    order: [
      ["creationDate", "ASC"],
      ["StigId", "ASC"],
    ],
  });
  return attachments.map(supplementalStigView);
});
