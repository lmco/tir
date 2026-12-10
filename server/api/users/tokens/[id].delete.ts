import { z } from "zod";
import { Token } from "~/db/models";
import { audit } from "~/server/audit/audit";
import { createApiError, parseOrThrow } from "~/server/utils/apiValidation";
import { requireSessionUser } from "~/server/utils/permissionCheck";
import { tokenAuditTarget } from "~/server/utils/token";
import { TokenIdSchema } from "~/server/utils/validation/fields";

const ParamsSchema = z.object({ id: TokenIdSchema }).strict();

export default defineEventHandler(async (event) => {
  const { user } = await requireSessionUser(event);
  const { id } = parseOrThrow(ParamsSchema, event.context.params ?? {}, { event, root: "params" });

  await sequelize.transaction(async (transaction) => {
    const token = await Token.findOne({
      where: { id, UserId: user.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!token) {
      throw createApiError({
        statusCode: 404,
        code: "NOT_FOUND",
        message: "Token not found.",
        requestId: event.context.requestId,
      });
    }
    await token.destroy({ transaction });
    await audit(
      event,
      { action: "token.delete", outcome: "success", target: tokenAuditTarget(token) },
      transaction,
    );
  });
  return { success: true };
});
