import { User } from "../../../db/models/user";
import { Token } from "../../../db/models/token";
import { SessionService } from "~/server/auth/sessionService";
import { anyAdminCanSignIn, LOCKOUT_REFUSAL } from "~/server/auth/signInMethod";
import { availableMethods, loadAuthConfig } from "~/server/utils/config/authConfig";
import { withLockoutGuardLock } from "~/server/auth/lockoutGuardLock";
import { audit } from "~/server/audit/audit";
import { tokenAuditTarget } from "~/server/utils/token";

const sessionService = new SessionService();

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await requireSessionUser(event, undefined, undefined, undefined);
  if (checkResult.UserRoleId !== 1) {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }
  const user = await User.findByPk(body.id);
  if (!user) throw createError({ statusCode: 404, statusMessage: "User not found." });
  const target = { type: "User", id: user.id, label: user.email, affectedUserId: user.id };

  await withLockoutGuardLock(async () => {
    const users = await User.findAll({ attributes: ["id", "UserRoleId", "creationMethod", "password"] });
    const available = availableMethods(await loadAuthConfig());
    const remaining = users.filter((u) => u.id !== user.id);
    if (anyAdminCanSignIn(users, available) && !anyAdminCanSignIn(remaining, available)) {
      await audit(event, {
        action: "user.delete",
        outcome: "denied",
        target,
        detail: { reason: "lockout guard" },
      });
      throw createError({ statusCode: 400, statusMessage: LOCKOUT_REFUSAL });
    }

    await sequelize.transaction(async (transaction) => {
      const account = await User.findByPk(user.id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!account) throw createError({ statusCode: 404, statusMessage: "User not found." });
      await sessionService.deleteSessionsForUser(user.id, transaction);
      const deletedTokens = await Token.findAll({
        where: { UserId: user.id },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (deletedTokens.length > 0) {
        await Token.destroy({ where: { UserId: user.id }, transaction });
      }
      await account.destroy({ transaction });
      await audit(
        event,
        {
          action: "user.delete",
          outcome: "success",
          target: { ...target, label: account.email },
          detail: { UserRoleId: account.UserRoleId, creationMethod: account.creationMethod },
        },
        transaction,
      );
      for (const token of deletedTokens) {
        await audit(
          event,
          {
            action: "token.delete",
            outcome: "success",
            target: tokenAuditTarget(token),
            detail: { reason: "account deleted" },
          },
          transaction,
        );
      }
    });
  });
  return { success: 1 };
});
