import { User, Boundary, BoundaryInterface, Boundary_User } from "../../../../db/models";
import { assertMayGiveRole } from "~/server/auth/ownerRole";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await requireSessionUser(event, undefined, body.BoundaryId, undefined);
  if (
    checkResult.BoundaryRoleId === 1 ||
    checkResult.BoundaryRoleId === 2 ||
    checkResult.UserRoleId === 1
  ) {
    assertMayGiveRole(
      { UserRoleId: checkResult.UserRoleId, memberRoleId: checkResult.BoundaryRoleId },
      body.BoundaryRoleId,
    );
    const user = await User.findByPk(body.UserId);
    const boundary = (await Boundary.findByPk(body.BoundaryId)) as BoundaryInterface;

    if (!user || !boundary) {
      if (!user) {
        logger.error(`Unable to find UserId`);
        return {
          success: false,
          error: "Unable to find UserId",
          id: body.UserId,
        };
      } else {
        logger.error(`Unable to find BoundaryId`);
        return {
          success: false,
          error: "Unable to find BoundaryId",
          id: body.BoundaryId,
        };
      }
    }
    if (await Boundary_User.findOne({ where: { BoundaryId: boundary.id, UserId: user.id } })) {
      throw createError({ statusCode: 409, statusMessage: "Already a member of this boundary." });
    }
    await boundary.addUser(user, { through: { BoundaryRoleId: body.BoundaryRoleId } });
    logger.info({
      service: "Boundary",
      message: `${user?.email} Successfully Added to: ${boundary.name}`,
    });
    return { success: true };
  } else {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }
});
