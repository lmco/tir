import { DateTime } from "luxon";
import { InferAttributes } from "sequelize";
import { z } from "zod";
import { Boundary, User, UserRole, Boundary_User } from "../../../db/models";
import { createControlRecordsForPolicyDocument } from "../../utils/controls";
import { requestsCompanyChange } from "../../utils/companyMove";
import { parseOrThrow } from "~/server/utils/apiValidation";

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
  })
  .strict();

export default defineEventHandler(async (event) => {
  const body = parseOrThrow(BodySchema, await readBody(event), { event, root: "body" });
  const checkResult = await userCheck(event, undefined, body.id.toString(), undefined);

  const boundary = await Boundary.findByPk(body.id, {
    include: [
      {
        model: Boundary_User,
      },
    ],
  });
  const originalBoundary = boundary?.name;
  if (!boundary) {
    logger.error(`No Boundary found for id: ${body.id}.`);
    throw createError({
      statusCode: 404,
      statusMessage: `No Boundary found for id: ${body.id}.`,
    });
  }

  boundary.lastUpdate = DateTime.now().toISO();

  const attributesToUpdate: Array<keyof InferAttributes<Boundary>> = [
    "name",
    "StigLibraryId",
    "PolicyDocumentId",
    "ClassificationId",
    "caveats",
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

    await boundary.save();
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
