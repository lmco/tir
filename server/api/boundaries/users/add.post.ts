import { UniqueConstraintError } from "sequelize";
import { z } from "zod";
import { User, Boundary, BoundaryInterface, Boundary_User } from "../../../../db/models";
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
    await Boundary_User.create({
      BoundaryId: boundary.id,
      UserId: user.id,
      BoundaryRoleId: body.BoundaryRoleId,
    }).catch((error) => {
      if (!(error instanceof UniqueConstraintError)) throw error;
      throw createError({ statusCode: 409, statusMessage: "Already a member of this boundary." });
    });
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
