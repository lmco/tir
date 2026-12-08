import { H3Error } from "h3";
import { DateTime } from "luxon";
import { User } from "../../db/models";
import { withLockoutGuardLock } from "./lockoutGuardLock";
import { SessionService } from "./sessionService";
import { demotionLocksOut, signInRefusal } from "./signInMethod";
import { availableMethods, loadAuthConfig } from "~/server/utils/config/authConfig";
import type { AuthEvent, SignInMethod } from "~/types/auth";
import { audit, SYSTEM } from "~/server/audit/audit";

export interface TestLoginResult {
  providerId: string;
  email: string;
  firstName: string;
  lastName: string;
  groups: string[];
  userRoleId: number | null;
  denied: boolean;
}

const sessionService = new SessionService();

/** Rejects a profile whose provider reports email_verified as anything but true. A missing claim is allowed. */
export function assertEmailVerified(claims: Record<string, any>, required: boolean): void {
  if (!required) return;
  const verified = claims?.email_verified;
  if (verified === undefined || verified === null) return;
  if (verified === true || verified === "true") return;
  throw new Error("The identity provider has not verified this email address.");
}

const ADMIN_ROLE_ID = 1;
const MAX_CAUSE_LENGTH = 512;
const ROLE_KEPT = "kept";

type ExternalMethod = Exclude<SignInMethod, "local">;

async function demotionWouldLockOut(user: User): Promise<boolean> {
  const admins = await User.findAll({
    where: { UserRoleId: ADMIN_ROLE_ID },
    attributes: ["id", "UserRoleId", "creationMethod", "password"],
  });
  return demotionLocksOut(admins, user.id, availableMethods(await loadAuthConfig()));
}

function clearLocalFallback(user: User) {
  user.set({ password: null, salt: null } as any);
}

export abstract class AuthProvider {
  abstract init(): Promise<void>;
  abstract authenticate(event: AuthEvent, credentials?: any): Promise<any>;
  handleCallback?(event: AuthEvent): Promise<any>;
  handleTestCallback?(event: AuthEvent): Promise<TestLoginResult>;
  validateToken?(token: string): Promise<any>;

  protected auditRefusedLogin(
    event: AuthEvent,
    authMethod: ExternalMethod,
    reason: string,
    triedName: string,
    extra: { userId?: number; cause?: string } = {},
  ): Promise<void> {
    const { userId, cause } = extra;
    return audit(event, {
      action: "auth.login",
      outcome: "denied",
      target: { type: "User", id: userId, label: triedName, affectedUserId: userId },
      detail: { authMethod, reason, ...(cause && { cause: cause.slice(0, MAX_CAUSE_LENGTH) }) },
    });
  }

  protected async finalizeLogin(
    event: AuthEvent,
    profile: { email: string | string[]; firstName: string; lastName: string },
    authMethod: ExternalMethod,
    userRoleId: number | null = null,
  ): Promise<{ sessionId: string; user: any }> {
    const { firstName, lastName } = profile;
    // Only the primary address links to an account: a secondary address equal to another
    // user's email must not sign in as that user.
    const email = (Array.isArray(profile.email) ? profile.email.find(Boolean) : profile.email) ?? "";
    if (!email) {
      await this.auditRefusedLogin(event, authMethod, "profile has no email address", "");
      throw new Error("The login profile has no email address.");
    }

    const user = await User.findOne({ where: { email } });
    const refusal = user && signInRefusal(user, authMethod);
    if (refusal) {
      await this.auditRefusedLogin(event, authMethod, "sign-in method mismatch", email, {
        userId: user!.id,
      });
      throw new H3Error(refusal);
    }

    const sessionData = {
      authMethod,
      ipAddress: event.node.req.headers["x-forwarded-for"] || event.node.req.socket?.remoteAddress,
      userAgent: event.node.req.headers["user-agent"],
    };
    const sequelize = User.sequelize!;
    const signedIn = (account: User, sessionId: string) => {
      sessionService.setSessionCookie(event, sessionId);
      return { sessionId, user: account };
    };

    if (!user) {
      const now = DateTime.now().toISO();
      const { created, sessionId } = await sequelize.transaction(async (transaction) => {
        const created = await User.create(
          {
            firstName,
            lastName,
            email,
            UserRoleId: userRoleId ?? 2,
            TimezoneId: 1,
            creationMethod: authMethod,
            creationDate: now,
            lastUpdate: now,
          },
          { transaction },
        );
        await audit(
          SYSTEM,
          {
            action: "user.create",
            outcome: "success",
            target: { type: "User", id: created.id, label: email, affectedUserId: created.id },
            detail: {
              UserRoleId: created.UserRoleId,
              creationMethod: authMethod,
              appliedBy: "first external login",
            },
          },
          transaction,
        );
        return {
          created,
          sessionId: await sessionService.openSession(created, event, sessionData, transaction),
        };
      });
      return signedIn(created, sessionId);
    }

    const roleTarget = { type: "User", id: user.id, label: email, affectedUserId: user.id };
    const signInWithChanges = (mappedRoleId?: number) =>
      sequelize.transaction(async (transaction) => {
        const account = await User.findByPk(user.id, {
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (!account) throw new H3Error("This account no longer exists.");
        const refusalNow = signInRefusal(account, authMethod);
        if (refusalNow) {
          await this.auditRefusedLogin(event, authMethod, "sign-in method mismatch", email, {
            userId: account.id,
          });
          throw new H3Error(refusalNow);
        }
        const previousRoleId = account.UserRoleId;
        const roleId = mappedRoleId ?? previousRoleId;
        const fallbackCleared = Boolean(account.password);
        if (!fallbackCleared && previousRoleId === roleId) return null;
        if (fallbackCleared) clearLocalFallback(account);
        account.UserRoleId = roleId;
        account.lastUpdate = DateTime.now().toISO();
        await account.save({ transaction });
        if (previousRoleId !== roleId) {
          await audit(
            SYSTEM,
            {
              action: "user.role.change",
              outcome: "success",
              target: roleTarget,
              detail: {
                from: { UserRoleId: previousRoleId },
                to: { UserRoleId: roleId },
                appliedBy: `${authMethod} group mappings`,
              },
            },
            transaction,
          );
        }
        return {
          account,
          sessionId: await sessionService.openSession(account, event, sessionData, transaction),
          fallbackCleared,
        };
      });
    const logFallbackCleared = () =>
      logger.info({
        service: "auth",
        message: `Local password cleared for ${email} after first ${authMethod} login`,
      });

    const roleDiffers = Boolean(userRoleId) && user.UserRoleId !== userRoleId;
    // Group mappings that give every Admin the User role would otherwise leave nobody to fix them.
    // The role is read under the lock every guarded role change holds, so it cannot become Admin
    // between this check and the save.
    const withRole =
      roleDiffers &&
      (await withLockoutGuardLock(async () => {
        const held = await User.findByPk(user.id, { attributes: ["UserRoleId"] });
        if (held?.UserRoleId === userRoleId) return null;
        const lowersAnAdmin = held?.UserRoleId === ADMIN_ROLE_ID;
        if (lowersAnAdmin && (await demotionWouldLockOut(user))) return ROLE_KEPT;
        return signInWithChanges(userRoleId!);
      }));
    if (withRole && withRole !== ROLE_KEPT) {
      if (withRole.fallbackCleared) logFallbackCleared();
      return signedIn(withRole.account, withRole.sessionId);
    }

    if (withRole === ROLE_KEPT) {
      await audit(SYSTEM, {
        action: "user.role.change",
        outcome: "denied",
        target: roleTarget,
        detail: {
          from: { UserRoleId: ADMIN_ROLE_ID },
          to: { UserRoleId: userRoleId },
          appliedBy: `${authMethod} group mappings`,
          reason: "lockout guard",
        },
      });
    }

    // The switch to this method is now proven, so the local fallback goes.
    let current = user;
    if (user.password) {
      const cleared = await signInWithChanges();
      if (cleared) {
        logFallbackCleared();
        return signedIn(cleared.account, cleared.sessionId);
      }
      const reread = await User.findByPk(user.id);
      if (!reread) throw new H3Error("This account no longer exists.");
      current = reread;
    }

    const sessionId = await sessionService.createSession(current, event, sessionData);

    return { sessionId, user: current };
  }
}
