import { Boundary } from "../../../db/models";

const ADMIN_ROLE_ID = 1;
const OWNER_ROLE_ID = 1;

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await userCheck(event, undefined, body.id, undefined);

  if (checkResult.BoundaryRoleId !== OWNER_ROLE_ID && checkResult.UserRoleId !== ADMIN_ROLE_ID) {
    logger.error(
      `${checkResult.user?.email} must be the Owner of boundary ${body.id} or an Admin to delete it.`,
    );
    throw createError({
      statusCode: 403,
      statusMessage: "Only the Owner of this Boundary or an Admin can delete it.",
    });
  }

  const boundary = await Boundary.findByPk(body.id);
  if (!boundary) {
    throw createError({ statusCode: 404, statusMessage: "Boundary could not be found." });
  }

  await boundary.destroy();
  logger.info({
    service: "Boundary",
    message: `User: ${checkResult.user?.email} Successfully Deleted Boundary:${boundary.name}`,
  });
  return { success: 1 };
});
