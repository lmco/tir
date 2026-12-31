import { Tier } from "../../../db/models";
import { loadReachableScope } from "../../utils/reachableScope";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await userCheck(event, undefined, undefined, body.id);

  const tier = await Tier.findAll({ where: { id: body.id } });

  if (tier.length > 0) {
    if (checkResult.UserRoleId !== 1 && !checkResult.TierRoleId) {
      const scope = await loadReachableScope(checkResult.user.id);
      if (!scope.reachableTierIds.has(Number(body.id))) {
        throw createError({
          statusCode: 401,
          statusMessage: "Permission Not Granted. Not a member of this Company",
        });
      }
    }
  }

  return tier;
});
