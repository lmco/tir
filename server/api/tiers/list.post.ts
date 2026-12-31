/* eslint-disable camelcase */
import { Tier, Tier_User, User } from "../../../db/models";
import {
  canListTierChildren,
  loadReachableScope,
  seesAllTierChildren,
} from "../../utils/reachableScope";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await userCheck(event, undefined, undefined, body.parentId);
  const scope = await loadReachableScope(checkResult.user.id);

  if (!canListTierChildren(checkResult.UserRoleId, body.parentId, checkResult.TierRoleId, scope)) {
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
        include: [
          {
            model: User,
            attributes: ["email"],
          },
        ],
      },
    ],
  });

  const showAll = seesAllTierChildren(
    checkResult.UserRoleId,
    body.parentId,
    checkResult.TierRoleId,
  );
  const visible = showAll
    ? tierList
    : tierList.filter((tier) => scope.reachableTierIds.has(tier.id));

  return visible.map((tier) => {
    const row = tier.toJSON() as { id: number; Tier_Users?: unknown[] };
    if (checkResult.UserRoleId !== 1 && !scope.memberTierIds.has(tier.id)) {
      row.Tier_Users = [];
    }
    return row;
  });
});
