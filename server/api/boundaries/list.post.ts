/* eslint-disable camelcase */
import { Boundary, Boundary_User, StigLibrary, System, User } from "../../../db/models";
import {
  canListTierChildren,
  loadReachableScope,
  seesAllTierChildren,
} from "../../utils/reachableScope";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await userCheck(event, undefined, undefined, body.TierId);
  const scope = await loadReachableScope(checkResult.user.id);

  if (!canListTierChildren(checkResult.UserRoleId, body.TierId, checkResult.TierRoleId, scope)) {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }

  const boundaries = await Boundary.findAll({
    where: [{ TierId: body.TierId }],
    include: [
      {
        model: Boundary_User,
        include: [
          {
            model: User,
            attributes: ["email"],
          },
        ],
      },
      {
        model: StigLibrary,
        attributes: ["id", "filename"],
      },
    ],
  });

  const showAll = seesAllTierChildren(checkResult.UserRoleId, body.TierId, checkResult.TierRoleId);
  const visible = showAll
    ? boundaries
    : boundaries.filter((item) => scope.memberBoundaryIds.has(item.id));

  const rows = [];
  for (const item of visible) {
    const count = await System.findAndCountAll({
      where: { BoundaryId: item.id },
    });
    const row = item.toJSON() as {
      id: number;
      systemCount?: number;
      Boundary_Users?: unknown[];
    };
    row.systemCount = count.count;
    if (checkResult.UserRoleId !== 1 && !scope.memberBoundaryIds.has(item.id)) {
      row.Boundary_Users = [];
    }
    rows.push(row);
  }

  return rows;
});
