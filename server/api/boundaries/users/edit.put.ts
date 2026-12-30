import { z } from "zod";
import {
  Boundary,
  BoundaryRole,
  Boundary_User,
  User,
  BoundaryInterface,
} from "../../../../db/models";
import { assertMayGiveRole } from "~/server/auth/ownerRole";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { BodyIdSchema, MemberRoleIdSchema } from "~/server/utils/validation/fields";

const BodySchema = z
  .object({
    UserId: BodyIdSchema,
    BoundaryId: BodyIdSchema,
    BoundaryRoleId: MemberRoleIdSchema,
  })
  .strict();

export default defineEventHandler(async (event) => {
  const body = parseOrThrow(BodySchema, await readBody(event), { event, root: "body" });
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
    const role = await BoundaryRole.findByPk(body.BoundaryRoleId);
    const boundary = (await Boundary.findByPk(body.BoundaryId)) as BoundaryInterface;

    const boundary_user = await Boundary_User.findOne({
      where: { BoundaryId: body.BoundaryId, UserId: body.UserId },
    });
    if (!boundary_user) {
      throw createError({ statusCode: 404, statusMessage: "Not a member of this boundary." });
    }

    if (body.BoundaryRoleId === 1) {
      const currentOwner = await Boundary_User.findOne({
        where: { BoundaryId: body.BoundaryId, BoundaryRoleId: body.BoundaryRoleId },
      });
      if (currentOwner?.dataValues.UserId === boundary_user.dataValues.UserId) {
        boundary_user?.setDataValue("BoundaryRoleId", body.BoundaryRoleId);
        await boundary_user?.save();
      } else {
        currentOwner?.setDataValue("BoundaryRoleId", 2);
        await currentOwner?.save();
        boundary_user?.setDataValue("BoundaryRoleId", body.BoundaryRoleId);
        await boundary_user?.save();
      }
    } else if (boundary_user?.dataValues.BoundaryRoleId === 1) {
      throw createError({
        statusCode: 401,
        statusMessage: "Set another User to Owner First",
      });
    } else {
      boundary_user?.setDataValue("BoundaryRoleId", body.BoundaryRoleId);
      await boundary_user?.save();
    }

    logger.info({
      service: "Boundary",
      message: `${boundary?.name}: user ${user?.email} role updated to: ${role?.name}`,
    });
    return boundary_user;
  } else {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }
});
