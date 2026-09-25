import { DateTime } from "luxon";
import { User, Timezone } from "../../../db/models";
import {
  accountMethod,
  anyAdminCanSignIn,
  isSignInMethod,
  methodChangeRefusal,
  LOCKOUT_REFUSAL,
} from "~/server/auth/signInMethod";
import { availableMethods, loadAuthConfig } from "~/server/utils/config/authConfig";
import { withLockoutGuardLock } from "~/server/auth/lockoutGuardLock";
import { SessionService } from "~/server/auth/sessionService";
import { audit } from "~/server/audit/audit";

const sessionService = new SessionService();
const LEFT_OUT_OF_THE_EDIT_LINE = ["id", "email", "UserRoleId"];

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await requireSessionUser(event, undefined, undefined, undefined);
  if (checkResult.UserRoleId !== 1 && checkResult.user.id !== body.id) {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }

  const user = await User.findByPk(body.id, { attributes: { exclude: ["password", "salt"] } });

  if (!user) {
    throw createError({
      statusCode: 404,
      statusMessage: "User not found.",
    });
  }

  const orginalUser = user.email;
  const methodBeforeEdit = accountMethod(user);

  if (body.email) {
    if (body.email !== user?.email) {
      const userExist = await User.findOne({ where: { email: body.email } });
      if (userExist) {
        logger.error(`Sorry, this email is taken ${body.email}`);
        throw createError({
          statusCode: 409,
          statusMessage: "Sorry, this email is taken",
        });
      }
      user.email = body.email;
    } else {
      delete body.email;
    }
  }
  const emailChange = Boolean(body.email);

  if (body.firstName && user.firstName !== body.firstName) {
    user.firstName = body.firstName;
  } else {
    delete body.firstName;
  }

  if (body.lastName && user.lastName !== body.lastName) {
    user.lastName = body.lastName;
  } else {
    delete body.lastName;
  }

  const roleChange = Boolean(body.UserRoleId) && user.UserRoleId !== body.UserRoleId;
  if (roleChange && checkResult.UserRoleId !== 1) {
    throw createError({
      statusCode: 403,
      statusMessage: "Only an administrator can change a user's role.",
    });
  }
  if (roleChange) {
    user.UserRoleId = body.UserRoleId;
  } else {
    delete body.UserRoleId;
  }

  if (body.signInMethod !== undefined && body.signInMethod !== accountMethod(user)) {
    if (!isSignInMethod(body.signInMethod)) {
      throw createError({ statusCode: 400, statusMessage: "Unknown sign-in method." });
    }
    const refusal = methodChangeRefusal(checkResult.user);
    if (refusal) throw createError({ statusCode: 403, statusMessage: refusal });
    user.creationMethod = body.signInMethod;
  } else {
    delete body.signInMethod;
  }

  if (body.ThemeId && user.ThemeId !== body.ThemeId) {
    user.ThemeId = body.ThemeId;
  } else {
    delete body.ThemeId;
  }

  if (body.timezone) {
    try {
      const timezone = await Timezone.findOne({ where: { name: body.timezone } });
      if (!timezone) {
        console.error(`Timezone with name ${body.timezone} not found.`);
        return;
      } else if (timezone.id !== user.TimezoneId) {
        user.TimezoneId = timezone.id;
      } else {
        delete body.timezone;
      }
    } catch (error) {
      console.error("Error editing user:", error);
    }
  }

  user.lastUpdate = DateTime.now().toISO();
  const target = { type: "User", id: user.id, label: orginalUser, affectedUserId: user.id };
  const saveWithEntries = () =>
    sequelize.transaction(async (transaction) => {
      const rowBeforeSave = await User.findByPk(user.id, {
        attributes: ["UserRoleId", "email"],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!rowBeforeSave) throw createError({ statusCode: 404, statusMessage: "User not found." });
      await user.save({ transaction });
      if (emailChange && rowBeforeSave.email !== user.email) {
        await audit(
          event,
          {
            action: "user.email.change",
            outcome: "success",
            target,
            detail: { from: { email: rowBeforeSave.email }, to: { email: user.email } },
          },
          transaction,
        );
      }
      if (!roleChange || rowBeforeSave.UserRoleId === user.UserRoleId) return;
      await audit(
        event,
        {
          action: "user.role.change",
          outcome: "success",
          target,
          detail: {
            from: { UserRoleId: rowBeforeSave.UserRoleId },
            to: { UserRoleId: user.UserRoleId },
          },
        },
        transaction,
      );
    });

  if (body.signInMethod === undefined && body.UserRoleId === undefined) {
    await saveWithEntries();
  } else {
    // The other accounts are read under the lock, so two Admins lowering each other at the same
    // moment cannot both pass.
    await withLockoutGuardLock(async () => {
      const others = await User.findAll({ attributes: ["id", "UserRoleId", "creationMethod", "password"] });
      const available = availableMethods(await loadAuthConfig());
      const before = others.find((u) => u.id === user.id);
      const after = others.map((u) =>
        u.id === user.id
          ? { UserRoleId: user.UserRoleId, creationMethod: user.creationMethod, password: u.password }
          : u,
      );
      if (anyAdminCanSignIn(others, available) && !anyAdminCanSignIn(after, available)) {
        const heldMethod = before ? accountMethod(before) : methodBeforeEdit;
        await audit(event, {
          action: roleChange ? "user.role.change" : "user.signInMethod.change",
          outcome: "denied",
          target,
          detail: {
            reason: "lockout guard",
            from: { UserRoleId: before?.UserRoleId, signInMethod: heldMethod },
            to: { UserRoleId: user.UserRoleId, signInMethod: body.signInMethod ?? heldMethod },
          },
        });
        throw createError({ statusCode: 400, statusMessage: LOCKOUT_REFUSAL });
      }
      await saveWithEntries();
    });
  }

  if (body.signInMethod !== undefined) {
    // A session opened through the old method must not outlive it. An Admin changing their
    // own method keeps the session that proves who they are.
    if (user.id !== checkResult.user.id) await sessionService.deleteSessionsForUser(user.id);
    logger.notice({
      service: "auth",
      message: `Sign-in method of ${user.email} changed from ${methodBeforeEdit} to ${body.signInMethod} by ${checkResult.user.email}`,
    });
  }

  const attributes = Object.keys(body).filter((key) => !LEFT_OUT_OF_THE_EDIT_LINE.includes(key));
  if (attributes.length > 0) {
    logger.info({
      service: "auth",
      message: `Edited User ${orginalUser}: ${attributes.join(", ")}`,
    });
  }

  return user;
});
