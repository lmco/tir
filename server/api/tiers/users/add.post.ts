import { UniqueConstraintError } from "sequelize";
import { z } from "zod";
import { User, Tier, TierInterface, Tier_User } from "../../../../db/models";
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
  const user = await User.findByPk(body.UserId);
  const tier = (await Tier.findByPk(body.TierId)) as TierInterface;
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
    await Tier_User.create({
      TierId: tier.id,
      UserId: user.id,
      TierRoleId: body.TierRoleId,
    }).catch((error) => {
      if (!(error instanceof UniqueConstraintError)) throw error;
      throw createError({ statusCode: 409, statusMessage: "Already a member of this company." });
    });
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
