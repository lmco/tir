import { Boundary, Boundary_User, StigLibrary, System, User } from "../../../db/models";
import { effectiveBoundaryRoles } from "~/server/auth/effectiveRole";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await userCheck(event, undefined, undefined, body.TierId);
  if (checkResult.TierRoleId || checkResult.UserRoleId === 1 || body.TierId === null) {
    const boundary = await Boundary.findAll({
      where: [{ TierId: body.TierId }],
      include: [
        {
          model: Boundary_User,
          where: { BoundaryRoleId: 1 },
          required: false,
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

    const myRoles = await effectiveBoundaryRoles(
      checkResult.user.id,
      boundary.map((row) => row.id),
    );
    for (let index = 0; index < boundary.length; ++index) {
      const count = await System.findAndCountAll({
        where: { BoundaryId: boundary[index].dataValues["id"] },
      });
      boundary[index].dataValues["systemCount"] = count.count;
    }

    return boundary.map((row) => ({
      ...row.toJSON(),
      myRoleId: myRoles.get(row.id)?.BoundaryRoleId ?? null,
    }));
  } else {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }
});
