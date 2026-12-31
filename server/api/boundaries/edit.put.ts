import { DateTime } from "luxon";
import { InferAttributes } from "sequelize";
import { z } from "zod";
import { Boundary, User, UserRole } from "../../../db/models";
import { createControlRecordsForPolicyDocument } from "../../utils/controls";
import { requestsCompanyChange } from "../../utils/companyMove";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { audit } from "~/server/audit/audit";

const MAX_POSTGRES_INTEGER = 2147483647;
const RowId = z.number().int().positive().max(MAX_POSTGRES_INTEGER);

const BodySchema = z
  .object({
    id: RowId,
    name: z.string().min(1, { message: "Name is required." }).optional(),
    TierId: RowId.optional(),
    StigLibraryId: RowId.optional(),
    PolicyDocumentId: RowId.optional(),
    ClassificationId: RowId.optional(),
    caveats: z.string().nullable().optional(),
    inheritRoles: z.boolean().optional(),
  })
  .strict();

function saveWithInheritanceEntry(event: any, boundary: Boundary, inheritedBefore: boolean) {
  return sequelize.transaction(async (transaction) => {
    const [changed] = await Boundary.update(
      { inheritRoles: boundary.inheritRoles },
      { where: { id: boundary.id, inheritRoles: inheritedBefore }, transaction },
    );
    if (changed === 0) {
      const otherFields = (boundary.changed() || []).filter((field) => field !== "inheritRoles");
      await boundary.save({ transaction, fields: otherFields });
      const stored = await Boundary.findByPk(boundary.id, {
        attributes: ["inheritRoles"],
        transaction,
      });
      boundary.setDataValue("inheritRoles", Boolean(stored?.inheritRoles));
      return;
    }
    await boundary.save({ transaction });
    await audit(
      event,
      {
        action: "boundary.inheritance.change",
        outcome: "success",
        target: { type: "Boundary", id: boundary.id, label: boundary.name },
        detail: {
          from: { inheritRoles: inheritedBefore },
          to: { inheritRoles: boundary.inheritRoles },
        },
      },
      transaction,
    );
  });
}

export default defineEventHandler(async (event) => {
  const body = parseOrThrow(BodySchema, await readBody(event), { event, root: "body" });
  const checkResult = await userCheck(event, undefined, body.id.toString(), undefined);

  const boundary = await Boundary.findByPk(body.id);
  const originalBoundary = boundary?.name;
  if (!boundary) {
    logger.error(`No Boundary found for id: ${body.id}.`);
    throw createError({
      statusCode: 404,
      statusMessage: `No Boundary found for id: ${body.id}.`,
    });
  }

  boundary.lastUpdate = DateTime.now().toISO();
  const inheritedBefore = Boolean(boundary.inheritRoles);

  const attributesToUpdate: Array<keyof InferAttributes<Boundary>> = [
    "name",
    "StigLibraryId",
    "PolicyDocumentId",
    "ClassificationId",
    "caveats",
    "inheritRoles",
  ];
  let editMsg = "Changed:";

  if (
    checkResult.BoundaryRoleId === 1 ||
    checkResult.BoundaryRoleId === 2 ||
    checkResult.UserRoleId === 1
  ) {
    if (requestsCompanyChange(body.TierId, boundary.TierId)) {
      throw createError({
        statusCode: 422,
        statusMessage: "A boundary cannot be moved to another company.",
      });
    }

    // An unchanged value passes so a boundary saved before this check can still be edited.
    const policyDocumentChanged =
      body.PolicyDocumentId !== undefined && body.PolicyDocumentId !== boundary.PolicyDocumentId;
    if (policyDocumentChanged && !(await isRmfVersion(body.PolicyDocumentId))) {
      throw createError({
        statusCode: 422,
        statusMessage: "The specified policy document does not have controls.",
      });
    }

    attributesToUpdate.forEach((attr) => {
      const value = body[attr as keyof typeof body];
      if (value !== undefined) {
        if (value !== boundary.dataValues[`${attr}`]) {
          editMsg += attr + " to " + value + ", ";
        }
        boundary.setDataValue(attr, value);
      }
    });

    if (Boolean(boundary.inheritRoles) === inheritedBefore) {
      await boundary.save();
    } else {
      await saveWithInheritanceEntry(event, boundary, inheritedBefore);
    }
    if (policyDocumentChanged) {
      await createControlRecordsForPolicyDocument(boundary.id, body.PolicyDocumentId);
    }
    logger.info({
      service: "Boundary",
      message: `User: ${checkResult.user?.email} Edited Boundary:"${originalBoundary}" ${editMsg}`,
    });
    return boundary;
  } else {
    logger.error(
      `${checkResult.user?.email} must be an Admin, Owner, or Co-Owner of ${boundary.name} to Edit.`,
    );
    throw createError({
      statusCode: 401,
      statusMessage: "Must be an Admin, Owner, or Co-Owner of this Enclave to Edit.",
    });
  }
});
