import { z } from "zod";
import { Token } from "~/db/models";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { requireSessionUser } from "~/server/utils/permissionCheck";
import {
  MAX_TOKEN_LIFETIME_DAYS,
  generateToken,
  parseExpiration,
  requestContext,
} from "~/server/utils/token";

const MAX_NAME_LENGTH = 100;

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

  const { token, tokenHash, prefix } = generateToken();
  const created = await Token.create({
    name,
    prefix,
    tokenHash,
    expiresAt: expiresAt.toISO() as string,
    UserId: user.id,
  });

  logger.notice({
    service: "Token",
    message: `${user.email} created token ${created.name} (${created.prefix})`,
    expiresAt: created.expiresAt,
    ...requestContext(event),
  });

  return {
    id: created.id,
    name: created.name,
    prefix: created.prefix,
    expiresAt: created.expiresAt,
    token,
  };
});
