import { z } from "zod";
import { System } from "~/db/models";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { SystemRoles } from "~/types/system";

const RoleSchema = z.object({
  role: z.preprocess(
    (value) => (value === "" ? SystemRoles.None : value),
    z
      .enum(SystemRoles, { error: `Expected one of: ${Object.values(SystemRoles).join(", ")}` })
      .optional(),
  ),
});

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await userCheck(event, undefined, body.BoundaryId, undefined);

  if (!checkResult.BoundaryRoleId) {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }
  if (checkResult.BoundaryRoleId === 4) {
    throw createError({
      statusCode: 401,
      statusMessage: "Reviewers are unable to edit Boundaries",
    });
  }

  const { role } = parseOrThrow(RoleSchema, body, { event, root: "body" });
  return System.create({ ...body, role, lastUpdate: Date.now() });
});
