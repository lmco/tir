import { z } from "zod";
import { User, Tier_User, Tier, TierInterface, TierRole } from "../../../../db/models";
import { assertMayGiveRole } from "~/server/auth/ownerRole";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { BodyIdSchema, MemberRoleIdSchema } from "~/server/utils/validation/fields";

const BodySchema = z
  .object({
    UserId: BodyIdSchema,
    TierId: BodyIdSchema,
    TierRoleId: MemberRoleIdSchema,
  })
  .strict();

export default defineEventHandler(async (event) => {
  const body = parseOrThrow(BodySchema, await readBody(event), { event, root: "body" });
  const checkResult = await requireSessionUser(event, undefined, undefined, String(body.TierId));
  if (
    checkResult.TierRoleId === 1 ||
    checkResult.TierRoleId === 2 ||
    checkResult.UserRoleId === 1
  ) {
    assertMayGiveRole(
      { UserRoleId: checkResult.UserRoleId, memberRoleId: checkResult.TierRoleId },
      body.TierRoleId,
    );
    const tier = (await Tier.findByPk(body.TierId)) as TierInterface;
    const user = await User.findByPk(body.UserId);
    const role = await TierRole.findByPk(body.TierRoleId);
    const tier_user = await Tier_User.findOne({
      where: { TierId: body.TierId, UserId: body.UserId },
    });
    if (!tier_user) {
      throw createError({ statusCode: 404, statusMessage: "Not a member of this company." });
    }
    if (body.TierRoleId === 1) {
      const currentOwner = await Tier_User.findOne({
        where: { TierId: body.TierId, TierRoleId: body.TierRoleId },
      });
      if (currentOwner?.dataValues.UserId === tier_user.dataValues.UserId) {
        tier_user?.setDataValue("TierRoleId", body.TierRoleId);
        await tier_user?.save();
      } else {
        currentOwner?.setDataValue("TierRoleId", 2);
        await currentOwner?.save();
        tier_user?.setDataValue("TierRoleId", body.TierRoleId);
        await tier_user?.save();
      }
    } else if (tier_user?.dataValues.TierRoleId === 1) {
      throw createError({
        statusCode: 401,
        statusMessage: "Set another User to Owner First",
      });
    } else {
      tier_user?.setDataValue("TierRoleId", body.TierRoleId);
      await tier_user?.save();
    }

    logger.info({
      service: "Tiers",
      message: `${tier?.name}: user ${user?.email} role updated to: ${role?.name}`,
    });
    return tier_user;
  } else {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }
});
