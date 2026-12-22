import { User, Tier, TierInterface, Tier_User } from "../../../../db/models";
import { assertMayGiveRole } from "~/server/auth/ownerRole";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const user = await User.findByPk(body.UserId);
  const tier = (await Tier.findByPk(body.TierId)) as TierInterface;
  const checkResult = await requireSessionUser(event, undefined, undefined, body.TierId);
  if (
    checkResult.TierRoleId === 1 ||
    checkResult.TierRoleId === 2 ||
    checkResult.UserRoleId === 1
  ) {
    assertMayGiveRole(
      { UserRoleId: checkResult.UserRoleId, memberRoleId: checkResult.TierRoleId },
      body.TierRoleId,
    );
    if (!user || !tier) {
      if (!user) {
        logger.error(`Unable to find UserId`);
        return {
          success: false,
          error: "Unable to find UserId",
          id: body.UserId,
        };
      } else {
        logger.error(`Unable to find TierId`);
        return {
          success: false,
          error: "Unable to find TierId",
          id: body.TierId,
        };
      }
    }
    if (await Tier_User.findOne({ where: { TierId: tier.id, UserId: user.id } })) {
      throw createError({ statusCode: 409, statusMessage: "Already a member of this company." });
    }
    await tier.addUser(user, { through: { TierRoleId: body.TierRoleId } });
    logger.info({
      service: "Tiers",
      message: `${user?.email} Successfully Added to: ${tier.name}`,
    });
    return { success: true };
  } else {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }
});
