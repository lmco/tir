import { DateTime } from "luxon";
import { z } from "zod";
import { Tier } from "../../../db/models";
import { requestsCompanyChange } from "../../utils/companyMove";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { audit } from "~/server/audit/audit";

const MAX_POSTGRES_INTEGER = 2147483647;
const RowId = z.number().int().positive().max(MAX_POSTGRES_INTEGER);

const BodySchema = z
  .object({
    id: RowId,
    name: z.string().min(1, { message: "Name is required." }).optional(),
    parentId: RowId.nullable().optional(),
    inheritRoles: z.boolean().optional(),
  })
  .strict();

function saveWithInheritanceEntry(event: any, tier: Tier, inheritedBefore: boolean) {
  return sequelize.transaction(async (transaction) => {
    const [changed] = await Tier.update(
      { inheritRoles: tier.inheritRoles },
      { where: { id: tier.id, inheritRoles: inheritedBefore }, transaction },
    );
    if (changed === 0) {
      const otherFields = (tier.changed() || []).filter((field) => field !== "inheritRoles");
      await tier.save({ transaction, fields: otherFields });
      const stored = await Tier.findByPk(tier.id, { attributes: ["inheritRoles"], transaction });
      tier.setDataValue("inheritRoles", Boolean(stored?.inheritRoles));
      return;
    }
    await tier.save({ transaction });
    await audit(
      event,
      {
        action: "company.inheritance.change",
        outcome: "success",
        target: { type: "Tier", id: tier.id, label: tier.name },
        detail: {
          from: { inheritRoles: inheritedBefore },
          to: { inheritRoles: tier.inheritRoles },
        },
      },
      transaction,
    );
  });
}

export default defineEventHandler(async (event) => {
  const body = parseOrThrow(BodySchema, await readBody(event), { event, root: "body" });
  const checkResult = await userCheck(event, undefined, undefined, body.id.toString());

  const tier = await Tier.findByPk(body.id);
  if (!tier) {
    logger.error(`Tier Item: ${body.id} not found.`);
    return { error: true, errorMsg: `Tier Item: ${body.id} not found.` };
  }

  if (
    checkResult.TierRoleId !== 1 &&
    checkResult.TierRoleId !== 2 &&
    checkResult.UserRoleId !== 1
  ) {
    logger.error(`Insufficient Permissions to Edit Company. User: ${checkResult.user?.email}`);
    throw createError({
      statusCode: 401,
      statusMessage: "Must be an Admin, Owner, or Co-Owner of this Company to Edit.",
    });
  }
  if (requestsCompanyChange(body.parentId, tier.parentId)) {
    throw createError({
      statusCode: 422,
      statusMessage: "A company cannot be moved under another company.",
    });
  }

  const inheritedBefore = Boolean(tier.inheritRoles);
  if (body.inheritRoles === true && !inheritedBefore && tier.parentId === null) {
    throw createError({
      statusCode: 422,
      statusMessage: "A company with no parent company cannot inherit roles.",
    });
  }
  tier.lastUpdate = DateTime.now().toISO();
  if (body.name !== undefined) tier.name = body.name;
  if (body.inheritRoles !== undefined) tier.inheritRoles = body.inheritRoles;
  if (Boolean(tier.inheritRoles) === inheritedBefore) {
    await tier.save();
  } else {
    await saveWithInheritanceEntry(event, tier, inheritedBefore);
  }
  logger.info({
    service: "Tiers",
    message: `${checkResult.user?.email} Successfully Edited: ${tier?.name}`,
  });
  return { error: false };
});
