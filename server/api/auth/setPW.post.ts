import { DateTime } from "luxon";
import { Token, User } from "../../../db/models";
import { generateSalt, hashPassword } from "~/server/utils/hash";
import { getPasswordViolations } from "~/server/utils/password";
import { accountMethod } from "~/server/auth/signInMethod";
import { SIGN_IN_METHOD_LABELS } from "~/types/auth";
import { audit } from "~/server/audit/audit";
import { tokenAuditTarget } from "~/server/utils/token";
import { SessionService } from "~/server/auth/sessionService";

const sessionService = new SessionService();

const config = useRuntimeConfig();

if (!config.secret_key) {
  throw new Error("secret_key is not set.");
}

const SECRET_KEY = config.secret_key as string;

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await requireSessionUser(event, undefined, undefined, undefined);

  const isAdmin = checkResult.UserRoleId === 1;
  const isSelf = checkResult.user?.email === body.email;

  if (!isAdmin && !isSelf) {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }

  const user = await User.findOne({ where: { email: body.email } });
  if (!user) {
    throw createError({
      statusCode: 401,
      statusMessage: "Unknown User.",
    });
  }

  if (accountMethod(user) !== "local") {
    throw createError({
      statusCode: 400,
      statusMessage: `This account signs in with ${SIGN_IN_METHOD_LABELS[accountMethod(user)]}. Change its sign-in method to Local before setting a password.`,
    });
  }

  const violations = await getPasswordViolations(body.password);
  if (violations.length > 0) {
    logger.info({
      service: "Auth",
      message: `Password set validation failed for user ${user.email}: ${violations.join("; ")}`,
    });

    throw createError({
      statusCode: 400,
      statusMessage: violations.join(" "),
    });
  }

  if (user.salt === null) {
    user.salt = generateSalt();
  }

  user.password = hashPassword(body.password, user.salt, SECRET_KEY);
  const now = DateTime.now().toISO();
  user.passwordChangedAt = now;
  user.lastUpdate = now;

  await sequelize.transaction(async (transaction) => {
    await user.save({ transaction });
    const revokeAccess = body.revokeAccess === true;
    if (revokeAccess && isSelf) {
      await sessionService.deleteOtherSessionsForUser(event, user.id, transaction);
    }
    if (revokeAccess && !isSelf) await sessionService.deleteSessionsForUser(user.id, transaction);
    const revokedTokens = revokeAccess
      ? await Token.findAll({
          where: { UserId: user.id },
          transaction,
          lock: transaction.LOCK.UPDATE,
        })
      : [];
    if (revokedTokens.length > 0) {
      await Token.destroy({ where: { UserId: user.id }, transaction });
    }
    await audit(
      event,
      {
        action: "user.password.set",
        outcome: "success",
        target: { type: "User", id: user.id, label: user.email, affectedUserId: user.id },
      },
      transaction,
    );
    for (const token of revokedTokens) {
      await audit(
        event,
        {
          action: "token.delete",
          outcome: "success",
          target: tokenAuditTarget(token),
          detail: { reason: "password set" },
        },
        transaction,
      );
    }
  });

  return { success: true };
});
