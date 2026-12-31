/* eslint-disable camelcase */
import { Tier, Tier_User, User } from "../../../db/models";
import { effectiveCompanyRoles } from "~/server/auth/effectiveRole";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await userCheck(event, undefined, undefined, body.parentId);
  if (!checkResult.TierRoleId && body.parentId !== null && checkResult.UserRoleId !== 1) {
    throw createError({
      statusCode: 401,
      statusMessage: "Not a Member of this Company",
    });
  }

  const tierList = await Tier.findAll({
    where: { parentId: body.parentId },
    include: [
      {
        model: Tier,
        as: "parent",
      },
      {
        model: Tier_User,
        where: { TierRoleId: 1 },
        required: false,
        include: [
          {
            model: User,
            attributes: ["email"],
          },
        ],
      },
    ],
  });
  const myRoles = await effectiveCompanyRoles(
    checkResult.user.id,
    tierList.map((row) => row.id),
  );
  return tierList.map((row) => ({
    ...row.toJSON(),
    myRoleId: myRoles.get(row.id)?.TierRoleId ?? null,
  }));
});
