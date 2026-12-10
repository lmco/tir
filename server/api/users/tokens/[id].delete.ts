import { z } from "zod";
import { Token } from "~/db/models";
import { createApiError, parseOrThrow } from "~/server/utils/apiValidation";
import { requireSessionUser } from "~/server/utils/permissionCheck";
import { requestContext } from "~/server/utils/token";
import { TokenIdSchema } from "~/server/utils/validation/fields";

const ParamsSchema = z.object({ id: TokenIdSchema }).strict();

export default defineEventHandler(async (event) => {
  const { user } = await requireSessionUser(event);
  const { id } = parseOrThrow(ParamsSchema, event.context.params ?? {}, { event, root: "params" });

  const token = await Token.findOne({ where: { id, UserId: user.id } });
  if (!token) {
    throw createApiError({
      statusCode: 404,
      code: "NOT_FOUND",
      message: "Token not found.",
      requestId: event.context.requestId,
    });
  }

  await token.destroy();
  logger.notice({
    service: "Token",
    message: `${user.email} deleted token ${token.name} (${token.prefix})`,
    ...requestContext(event),
  });
  return { success: true };
});
