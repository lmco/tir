import { z } from "zod";
import { Token, User } from "~/db/models";
import { audit } from "~/server/audit/audit";
import { SessionService } from "~/server/auth/sessionService";
import { createApiError, parseOrThrow } from "~/server/utils/apiValidation";
import { requireSessionUser } from "~/server/utils/permissionCheck";
import {
  MAX_TOKEN_LIFETIME_DAYS,
  MAX_TOKENS_PER_USER,
  generateToken,
  parseExpiration,
  tokenAuditTarget,
} from "~/server/utils/token";

const MAX_NAME_LENGTH = 100;
const sessionService = new SessionService();

const BodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, { message: "Token name is required." })
      .max(MAX_NAME_LENGTH, { message: `Token name is at most ${MAX_NAME_LENGTH} characters.` }),
    expiresAt: z.string().transform((value, context) => {
      const expiresAt = parseExpiration(value);
      if (expiresAt) return expiresAt;
      context.addIssue({
        code: "custom",
        message: `Expiration must be a date within the next ${MAX_TOKEN_LIFETIME_DAYS} days.`,
      });
      return z.NEVER;
    }),
  })
  .strict();

export default defineEventHandler(async (event) => {
  const { user } = await requireSessionUser(event);
  const { name, expiresAt } = parseOrThrow(BodySchema, await readBody(event), {
    event,
    root: "body",
  });

  const { token: plaintext, tokenHash, prefix } = generateToken();
  const created = await sequelize.transaction(async (transaction) => {
    await User.findByPk(user.id, {
      attributes: ["id"],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!(await sessionService.hasSession(event, transaction))) {
      throw createApiError({
        statusCode: 401,
        code: "UNAUTHORIZED",
        message: "Sign in again to create a token.",
        requestId: event.context.requestId,
      });
    }
    const tokensHeld = await Token.count({ where: { UserId: user.id }, transaction });
    if (tokensHeld >= MAX_TOKENS_PER_USER) {
      throw createApiError({
        statusCode: 409,
        code: "CONFLICT",
        message: `An account can hold ${MAX_TOKENS_PER_USER} API tokens, expired ones included. Delete one before creating another.`,
        requestId: event.context.requestId,
      });
    }
    const token = await Token.create(
      { name, prefix, tokenHash, expiresAt: expiresAt.toISO() as string, UserId: user.id },
      { transaction },
    );
    await audit(
      event,
      {
        action: "token.create",
        outcome: "success",
        target: tokenAuditTarget(token),
        detail: { expiresAt: token.expiresAt },
      },
      transaction,
    );
    return token;
  });

  return {
    id: created.id,
    name: created.name,
    prefix: created.prefix,
    expiresAt: created.expiresAt,
    token: plaintext,
  };
});
