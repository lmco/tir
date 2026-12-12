import { Identity, Token, User } from "../../../db/models";
import { getPasswordViolations } from "~/server/utils/password";
import { setLocalPassword } from "~/server/auth/localLogin";
import { audit } from "~/server/audit/audit";
import { tokenAuditTarget } from "~/server/utils/token";
import { SessionService } from "~/server/auth/sessionService";
import { assertCallerStillAdmin, lockAccountForCaller } from "~/server/auth/accountLock";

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

  await sequelize.transaction(async (transaction) => {
    await lockAccountForCaller(event, checkResult.user, user.id, transaction);
    const localIdentity = await Identity.findOne({
      where: { UserId: user.id, kind: "local" },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!isAdmin && !localIdentity) {
      throw createError({
        statusCode: 401,
        statusMessage: "Only an Admin can give this account a password.",
      });
    }
    if (!isSelf || !localIdentity) await assertCallerStillAdmin(checkResult.user, transaction);
    const { created } = await setLocalPassword(user.id, body.password, SECRET_KEY, transaction);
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
        detail: { localIdentityCreated: created },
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
