import { z } from "zod";
import { Boundary, Tier } from "../../../db/models";
import { parseOrThrow } from "~/server/utils/apiValidation";

const ADMIN_ROLE_ID = 1;
const OWNER_ROLE_ID = 1;
const MAX_POSTGRES_INTEGER = 2147483647;

const BodySchema = z.object({ id: z.number().int().positive().max(MAX_POSTGRES_INTEGER) }).strict();

export default defineEventHandler(async (event) => {
  const { id } = parseOrThrow(BodySchema, await readBody(event), { event, root: "body" });
  const checkResult = await userCheck(event, undefined, undefined, String(id));

  if (checkResult.TierRoleId !== OWNER_ROLE_ID && checkResult.UserRoleId !== ADMIN_ROLE_ID) {
    logger.error(
      `Insufficient Permissions to delete company ${id}. User: ${checkResult.user?.email}`,
    );
    throw createError({
      statusCode: 403,
      statusMessage: "Only the Owner of this Company or an Admin can delete it.",
    });
  }

  const tier = await Tier.findByPk(id);
  if (!tier) {
    throw createError({ statusCode: 404, statusMessage: "Company could not be found." });
  }
  const subTiers = await Tier.findAll({ where: { parentId: id } });
  if (subTiers.length > 0) {
    throw createError({
      statusCode: 409,
      statusMessage: "Please remove any Companies nested within the one you are trying to delete.",
    });
  }
  const boundaryCount = await Boundary.count({ where: { TierId: id } });
  if (boundaryCount > 0) {
    throw createError({
      statusCode: 409,
      statusMessage: "Please remove any Boundaries within the Company you are trying to delete.",
    });
  }

  await tier.destroy();
  logger.info({
    service: "Tiers",
    message: `${checkResult.user?.email} Successfully Deleted: ${tier.name}`,
  });
  return { success: 1 };
});
