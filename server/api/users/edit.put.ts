import { DateTime } from "luxon";
import { User, Timezone } from "../../../db/models";
import { addressRefusal } from "~/server/auth/accountCreation";
import { LOCKOUT_REFUSAL } from "~/server/auth/identityGuard";
import { changeLocksOut } from "~/server/auth/identityGuardState";
import { loadAuthConfig } from "~/server/utils/config/authConfig";
import { withLockoutGuardLock } from "~/server/auth/lockoutGuardLock";
import {
  auditLostAdminRole,
  lockAccountForAdmin,
  lockAccountForCaller,
} from "~/server/auth/accountLock";
import { audit } from "~/server/audit/audit";

const ADDRESS_REFUSALS = {
  heldByAnAccount: "Sorry, this email is taken",
  heldByAPlaceholder: "This email is held by a sign-in of another account.",
};
const ADMIN_ROLE_ID = 1;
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

  const user = await User.findByPk(body.id);

  if (!user) {
    throw createError({
      statusCode: 404,
      statusMessage: "User not found.",
    });
  }

  const orginalUser = user.email;

  if (body.email) {
    if (body.email !== user?.email) {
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
  const asAdmin = roleChange || user.id !== checkResult.user.id;
  const lockAccount = asAdmin ? lockAccountForAdmin : lockAccountForCaller;
  const saveWithEntries = () =>
    sequelize.transaction(async (transaction) => {
      await lockAccount(event, checkResult.user, user.id, transaction);
      const rowBeforeSave = await User.findByPk(user.id, {
        attributes: ["UserRoleId", "email"],
        transaction,
      });
      if (!rowBeforeSave) throw createError({ statusCode: 404, statusMessage: "User not found." });
      const refusal = emailChange && (await addressRefusal(user.email, transaction, user.id));
      if (refusal) throw createError({ statusCode: 409, statusMessage: ADDRESS_REFUSALS[refusal] });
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

  if (!roleChange) {
    await saveWithEntries();
  } else {
    // The other accounts are read under the lock, so two Admins lowering each other at the same
    // moment cannot both pass.
    await withLockoutGuardLock(async () => {
      const config = await loadAuthConfig();
      const lowered = { type: "roleLowered", userId: user.id } as const;
      const guard = await sequelize.transaction(async (transaction) => {
        const stored = await User.findByPk(user.id, { attributes: ["UserRoleId"], transaction });
        const lowersAnAdmin =
          stored?.UserRoleId === ADMIN_ROLE_ID && user.UserRoleId !== ADMIN_ROLE_ID;
        const locksOut = lowersAnAdmin && (await changeLocksOut(lowered, config, transaction));
        return { storedRoleId: stored?.UserRoleId, locksOut };
      });
      if (guard.locksOut) {
        await audit(event, {
          action: "user.role.change",
          outcome: "denied",
          target,
          detail: {
            reason: "lockout guard",
            from: { UserRoleId: guard.storedRoleId },
            to: { UserRoleId: user.UserRoleId },
          },
        });
        throw createError({ statusCode: 400, statusMessage: LOCKOUT_REFUSAL });
      }
      await saveWithEntries();
    }).catch((error) =>
      auditLostAdminRole(event, error, {
        action: "user.role.change",
        target,
        detail: { to: { UserRoleId: user.UserRoleId } },
      }),
    );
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
