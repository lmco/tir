/* eslint-disable camelcase */
import { z } from "zod";
import { Boundary_Stig, Stig, System } from "~/db/models";
import { audit } from "~/server/audit/audit";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { BOUNDARY_MANAGERS, requireBoundaryRole } from "~/server/utils/permissionCheck";
import {
  boundaryAuditTarget,
  isLockConflict,
  lockBoundaryForStigChange,
  lockSystemsOfBoundary,
  supplementalStigRefusal,
  stigAuditDetail,
} from "~/server/utils/supplementalStigs";
import { BoundaryIdSchema, StigIdSchema } from "~/server/utils/validation/fields";

const ParamsSchema = z.object({ boundaryId: BoundaryIdSchema, stigId: StigIdSchema }).strict();

export default defineEventHandler(async (event) => {
  const { boundaryId, stigId } = parseOrThrow(ParamsSchema, event.context.params ?? {}, {
    event,
    root: "params",
  });
  await requireBoundaryRole(
    event,
    boundaryId,
    BOUNDARY_MANAGERS,
    "Only an Owner or Co-owner of this boundary can detach a supplemental STIG.",
  );

  const detaching = sequelize.transaction(async (transaction) => {
    const boundary = await lockBoundaryForStigChange(event, boundaryId, transaction);
    const attachment = await Boundary_Stig.findOne({
      where: { BoundaryId: boundaryId, StigId: stigId },
      include: [{ model: Stig, attributes: ["id", "stigid", "version", "stigRelease"] }],
      transaction,
    });
    if (!attachment)
      throw supplementalStigRefusal(event, 404, "This STIG is not attached to the boundary.");

    await lockSystemsOfBoundary(boundaryId, transaction);
    const systemsUsingIt = await System.count({
      where: { BoundaryId: boundaryId },
      include: [{ model: Stig, where: { id: stigId }, required: true, attributes: [] }],
      distinct: true,
      transaction,
    });
    if (systemsUsingIt > 0) {
      throw supplementalStigRefusal(
        event,
        409,
        `${systemsUsingIt} system${
          systemsUsingIt === 1 ? " in this boundary still uses" : "s in this boundary still use"
        } this STIG. Remove it from them first.`,
      );
    }

    await attachment.destroy({ transaction });
    await audit(
      event,
      {
        action: "boundary.stig.detach",
        outcome: "success",
        target: boundaryAuditTarget(boundary),
        detail: { ...stigAuditDetail(attachment.Stig as Stig), reason: attachment.reason },
      },
      transaction,
    );
  });
  await detaching.catch((error) => {
    if (!isLockConflict(error)) throw error;
    throw supplementalStigRefusal(
      event,
      409,
      "Another change to this boundary's systems got in the way. Try again.",
    );
  });
  return { success: true };
});
