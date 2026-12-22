import { Tier } from "../../../db/models";

const ADMIN_ROLE_ID = 1;
const OWNER_ROLE_ID = 1;

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await userCheck(event, undefined, undefined, body.id);

  if (checkResult.TierRoleId !== OWNER_ROLE_ID && checkResult.UserRoleId !== ADMIN_ROLE_ID) {
    logger.error(
      `Insufficient Permissions to delete company ${body.id}. User: ${checkResult.user?.email}`,
    );
    throw createError({
      statusCode: 403,
      statusMessage: "Only the Owner of this Company or an Admin can delete it.",
    });
  }

  const tier = await Tier.findByPk(body.id);
  if (!tier) {
    throw createError({ statusCode: 404, statusMessage: "Company could not be found." });
  }
  const subTiers = await Tier.findAll({ where: { parentId: body.id } });
  if (subTiers.length > 0) {
    throw createError({
      statusCode: 401,
      statusMessage: "Please remove any Companies nested within the one you are trying to delete.",
    });
  }

  await tier.destroy();
  logger.info({
    service: "Tiers",
    message: `${checkResult.user?.email} Successfully Deleted: ${tier.name}`,
  });
  return { success: 1 };
});
