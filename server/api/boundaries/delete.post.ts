import { z } from "zod";
import { Boundary } from "../../../db/models";
import { parseOrThrow } from "~/server/utils/apiValidation";

const ADMIN_ROLE_ID = 1;
const OWNER_ROLE_ID = 1;
const MAX_POSTGRES_INTEGER = 2147483647;

const BodySchema = z.object({ id: z.number().int().positive().max(MAX_POSTGRES_INTEGER) }).strict();

export default defineEventHandler(async (event) => {
  const { id } = parseOrThrow(BodySchema, await readBody(event), { event, root: "body" });
  const checkResult = await userCheck(event, undefined, id, undefined);

  if (checkResult.BoundaryRoleId !== OWNER_ROLE_ID && checkResult.UserRoleId !== ADMIN_ROLE_ID) {
    logger.error(
      `${checkResult.user?.email} must be the Owner of boundary ${id} or an Admin to delete it.`,
    );
    throw createError({
      statusCode: 403,
      statusMessage: "Only the Owner of this Boundary or an Admin can delete it.",
    });
  }

  const boundary = await Boundary.findByPk(id);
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
