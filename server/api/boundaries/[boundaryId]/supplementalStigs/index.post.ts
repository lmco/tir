/* eslint-disable camelcase */
import { z } from "zod";
import { Boundary_Stig, Stig } from "~/db/models";
import { utcNow } from "~/db/utcNow";
import { audit } from "~/server/audit/audit";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { BOUNDARY_MANAGERS, requireBoundaryRole } from "~/server/utils/permissionCheck";
import {
  attachedReleaseOfSameProduct,
  baselineReleaseOfSameProduct,
  boundaryAuditTarget,
  lockBoundaryForStigChange,
  releaseLabel,
  supplementalStigRefusal,
  stigAuditDetail,
  supplementalStigIncludes,
  supplementalStigView,
} from "~/server/utils/supplementalStigs";
import { BoundaryIdSchema, BodyIdSchema } from "~/server/utils/validation/fields";

const MAX_REASON_LENGTH = 2000;

const ParamsSchema = z.object({ boundaryId: BoundaryIdSchema }).strict();
const BodySchema = z
  .object({
    stigId: BodyIdSchema,
    reason: z
      .string()
      .trim()
      .min(1, { message: "A reason is required." })
      .max(MAX_REASON_LENGTH, { message: `A reason is at most ${MAX_REASON_LENGTH} characters.` }),
  })
  .strict();

export default defineEventHandler(async (event) => {
  const { boundaryId } = parseOrThrow(ParamsSchema, event.context.params ?? {}, {
    event,
    root: "params",
  });
  const { user } = await requireBoundaryRole(
    event,
    boundaryId,
    BOUNDARY_MANAGERS,
    "Only an Owner or Co-owner of this boundary can attach a supplemental STIG.",
  );
  const { stigId, reason } = parseOrThrow(BodySchema, await readBody(event), {
    event,
    root: "body",
  });

  return sequelize.transaction(async (transaction) => {
    const boundary = await lockBoundaryForStigChange(event, boundaryId, transaction);
    const stig = await Stig.findByPk(stigId, { transaction, lock: transaction.LOCK.SHARE });
    if (!stig) throw supplementalStigRefusal(event, 404, "STIG not found.");

    const inBaseline = await baselineReleaseOfSameProduct(boundary, stig, transaction);
    if (inBaseline) {
      throw supplementalStigRefusal(
        event,
        409,
        `The boundary's baseline library already has ${releaseLabel(inBaseline)}.`,
      );
    }
    const attached = await attachedReleaseOfSameProduct(boundaryId, stig, transaction);
    if (attached) {
      throw supplementalStigRefusal(
        event,
        409,
        `The boundary already carries ${releaseLabel(attached)} as a supplemental STIG.`,
      );
    }

    const now = utcNow();
    await Boundary_Stig.create(
      {
        BoundaryId: boundaryId,
        StigId: stigId,
        reason,
        addedBy: user.id,
        creationDate: now,
        lastUpdate: now,
      },
      { transaction },
    );
    await audit(
      event,
      {
        action: "boundary.stig.attach",
        outcome: "success",
        target: boundaryAuditTarget(boundary),
        detail: { ...stigAuditDetail(stig), reason },
      },
      transaction,
    );

    const attachment = await Boundary_Stig.findOne({
      where: { BoundaryId: boundaryId, StigId: stigId },
      include: supplementalStigIncludes,
      transaction,
      rejectOnEmpty: true,
    });
    return supplementalStigView(attachment);
  });
});
