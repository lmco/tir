import { z } from "zod";
import { Tier, Tier_User } from "../../../db/models";
import { requestsCompanyChange } from "../../utils/companyMove";
import { parseOrThrow } from "~/server/utils/apiValidation";

const MAX_POSTGRES_INTEGER = 2147483647;
const RowId = z.number().int().positive().max(MAX_POSTGRES_INTEGER);

const BodySchema = z
  .object({
    id: RowId,
    name: z.string().min(1, { message: "Name is required." }).optional(),
    parentId: RowId.nullable().optional(),
  })
  .strict();

export default defineEventHandler(async (event) => {
  const body = parseOrThrow(BodySchema, await readBody(event), { event, root: "body" });
  const checkResult = await userCheck(event, undefined, undefined, body.id.toString());

  const tier = await Tier.findByPk(body.id, {
    include: [
      {
        model: Tier_User,
      },
    ],
  });
  if (!tier) {
    logger.error(`Tier Item: ${body.id} not found.`);
    return { error: true, errorMsg: `Tier Item: ${body.id} not found.` };
  }

  if (
    checkResult.TierRoleId === 1 ||
    checkResult.TierRoleId === 2 ||
    checkResult.UserRoleId === 1
  ) {
    if (requestsCompanyChange(body.parentId, tier.parentId)) {
      throw createError({
        statusCode: 422,
        statusMessage: "A company cannot be moved under another company.",
      });
    }
    if (body.name !== undefined) tier.name = body.name;
    await tier.save();
    logger.info({
      service: "Tiers",
      message: `${checkResult.user?.email} Successfully Edited: ${tier?.name}`,
    });
    return { error: false };
  } else {
    logger.error(`Insufficient Permissions to Edit Company. User: ${checkResult.user?.email}`);
    throw createError({
      statusCode: 401,
      statusMessage: "Must be an Admin, Owner, or Co-Owner of this Company to Edit.",
    });
  }
});
