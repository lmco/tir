import { H3Error } from "h3";
import type { Transaction } from "sequelize";
import { User } from "../../db/models";
import {
  BindNeedsLockError,
  loginCanLowerARole,
  PlaceholderAlreadyBoundError,
  SignInRemovedError,
  signInExternal,
  type ExternalLoginProfile,
  type ExternalLoginResult,
} from "./externalLogin";
import {
  auditHeldLoginConnected,
  connectHeldLogin,
  connectSignedInThrough,
  finishHeldLoginConnect,
  holdConnectPrompt,
  holdSignedInConnect,
} from "./connectFlow";
import { ConnectPromptError } from "./connectPromptError";
import { signInAvailability } from "./identityGuard";
import { loginAddresses, type ExternalIdentityKind, type LoginRejection } from "./loginDecision";
import { withLockoutGuardLock } from "./lockoutGuardLock";
import { SessionService } from "./sessionService";
import { loadAuthConfig } from "~/server/utils/config/authConfig";
import type { AuthEvent } from "~/types/auth";
import { audit, SYSTEM } from "~/server/audit/audit";

export interface TestLoginResult {
  providerId: string;
  email: string;
  firstName: string;
  lastName: string;
  groups: string[];
  userRoleId: number | null;
  denied: boolean;
  warning?: string;
}

export const NO_EMAIL_TEST_WARNING =
  "The profile has no email address. A login already connected to an account can sign in, but a first login cannot create or connect an account.";

export const UNVERIFIED_EMAIL_TEST_WARNING =
  "The provider reports this email address as unverified. A login already connected to an account can sign in, but a first login cannot create an account or connect by its email.";

export const NO_VERIFIED_EMAIL_TEST_WARNING =
  "The provider reports no verified primary email address. A login already connected to an account can sign in, but a first login cannot create or connect an account.";

export function testLoginWarning(
  profile: { email: string; emailVerified?: boolean | null },
  requireVerifiedEmail: boolean,
): string | undefined {
  if (!profile.email) return NO_EMAIL_TEST_WARNING;
  if (requireVerifiedEmail && profile.emailVerified === false) return UNVERIFIED_EMAIL_TEST_WARNING;
  return undefined;
}

const sessionService = new SessionService();

export function emailVerifiedClaim(claims: Record<string, any>): boolean | null {
  const verified = claims?.email_verified;
  if (verified === undefined || verified === null) return null;
  return verified === true || verified === "true";
}

export const CONNECT_REQUIRED_REFUSAL =
  "This email address belongs to an existing account. To connect this login to it, sign in to that account the way you usually do within 10 minutes, or ask an administrator to connect it.";
export const NO_PROVIDER_UID_REFUSAL =
  "This sign-in provider has no identifier yet. An administrator has to save the sign-in settings again.";
export const BIND_RACE_REFUSAL =
  "Another sign-in completed this login at the same moment. Sign in again.";
export const SIGN_IN_REMOVED_REFUSAL =
  "This sign-in was removed from its account while you signed in. Sign in again.";

export interface LoginPolicy {
  requireVerifiedEmail: boolean;
  createAccounts: boolean;
}

const REJECTION_REFUSALS: Record<LoginRejection, { reason: string; message: string }> = {
  noEmail: {
    reason: "profile has no email address",
    message: "The login profile has no email address.",
  },
  addressHeldByTwoUsers: {
    reason: "address held by two accounts",
    message:
      "This email address is held by more than one account. Ask an administrator to resolve it.",
  },
  addressUnverified: {
    reason: "address unverified",
    message:
      "The sign-in provider has not verified this email address. Verify it with the provider and sign in again.",
  },
  accountCreationOff: {
    reason: "account creation off",
    message: "No account exists for this login. Ask an administrator to create one.",
  },
  providerDisabled: {
    reason: "provider disabled",
    message: "This sign-in provider is turned off. Sign in another way or ask an administrator.",
  },
};

const ADMIN_ROLE_ID = 1;
const MAX_CAUSE_LENGTH = 512;

type SignedIn = Extract<ExternalLoginResult, { outcome: "known" | "bind" | "create" }>;

const accountTarget = (user: User) => ({
  type: "User",
  id: user.id,
  label: user.email,
  affectedUserId: user.id,
});

async function auditLoginChanges(
  signedIn: SignedIn,
  login: ExternalLoginProfile,
  transaction: Transaction,
): Promise<boolean> {
  const { user, identity, role } = signedIn;
  const key = { kind: login.kind, providerUid: login.providerUid, externalKey: login.externalKey };
  if (signedIn.outcome === "create") {
    await audit(
      SYSTEM,
      {
        action: "user.create",
        outcome: "success",
        target: accountTarget(user),
        detail: {
          UserRoleId: user.UserRoleId,
          identity: { id: identity.id, ...key },
          appliedBy: "first external login",
        },
      },
      transaction,
    );
  }
  if (signedIn.outcome === "bind") {
    await audit(
      SYSTEM,
      {
        action: "identity.bind",
        outcome: "success",
        target: { type: "Identity", id: identity.id, label: user.email, affectedUserId: user.id },
        detail: { ...key, placeholderEmail: identity.placeholderEmail },
      },
      transaction,
    );
  }
  const roleChanged = role.from !== role.to;
  if (roleChanged) {
    await audit(
      SYSTEM,
      {
        action: "user.role.change",
        outcome: "success",
        target: accountTarget(user),
        detail: {
          from: { UserRoleId: role.from },
          to: { UserRoleId: role.to },
          appliedBy: `${login.kind} group mappings`,
        },
      },
      transaction,
    );
  }
  return signedIn.outcome !== "known" || roleChanged;
}

export abstract class AuthProvider {
  abstract init(): Promise<void>;
  abstract authenticate(event: AuthEvent, credentials?: any): Promise<any>;
  handleCallback?(event: AuthEvent): Promise<any>;
  handleTestCallback?(event: AuthEvent): Promise<TestLoginResult>;
  validateToken?(token: string): Promise<any>;

  protected auditRefusedLogin(
    event: AuthEvent,
    authMethod: ExternalIdentityKind,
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
    login: ExternalLoginProfile,
    policy: LoginPolicy,
  ): Promise<{ sessionId: string; user: User; connect: string | null }> {
    const { requireVerifiedEmail, createAccounts } = policy;
    const authMethod = login.kind;
    const triedName = loginAddresses(login.email)[0] ?? "";
    if (!login.providerUid) {
      await this.auditRefusedLogin(event, authMethod, "provider has no identifier", triedName);
      throw new H3Error(NO_PROVIDER_UID_REFUSAL);
    }
    const connectFor = event.context?.connectFor as
      | { sessionId: string; user: User; confirm?: boolean }
      | undefined;
    if (connectFor?.confirm) {
      const connect = await holdSignedInConnect(event, login, requireVerifiedEmail, connectFor);
      return { sessionId: connectFor.sessionId, user: connectFor.user, connect };
    }
    if (connectFor) {
      const connected = await connectSignedInThrough(
        event,
        login,
        requireVerifiedEmail,
        connectFor.user,
      );
      return { ...connectFor, connect: connected.outcome };
    }
    const sessionData = {
      authMethod,
      ipAddress: event.node.req.headers["x-forwarded-for"] || event.node.req.socket?.remoteAddress,
      userAgent: event.node.req.headers["user-agent"],
    };

    const signInWithChanges = async (underLockoutGuardLock: boolean) => {
      const config = await loadAuthConfig();
      const available = signInAvailability(config);
      return User.sequelize!.transaction(async (transaction) => {
        const settings = {
          requireVerifiedEmail,
          createAccounts,
          available,
          underLockoutGuardLock,
        };
        const result = await signInExternal(login, settings, transaction);
        if (result.outcome === "connectRequired" || result.outcome === "rejected") {
          return { result, sessionId: null, held: null };
        }
        const held = await connectHeldLogin(event, result.user.id, config, transaction);
        const changed = await auditLoginChanges(result, login, transaction);
        const sessionId =
          changed || held.outcome === "connected"
            ? await sessionService.openSession(result.user, event, sessionData, transaction)
            : await sessionService.openSessionOn(transaction, result.user, event, sessionData);
        if (held.outcome === "connected") {
          const session = { id: sessionId, authMethod };
          await auditHeldLoginConnected(event, result.user, session, held, transaction);
        }
        return { result, sessionId, held };
      });
    };

    const signInUnderLock = () => withLockoutGuardLock(() => signInWithChanges(true));
    const signIn = async () => {
      if (loginCanLowerARole(login)) return signInUnderLock();
      try {
        return await signInWithChanges(false);
      } catch (error) {
        if (!(error instanceof BindNeedsLockError)) throw error;
        return signInUnderLock();
      }
    };

    let attempt: Awaited<ReturnType<typeof signInWithChanges>>;
    try {
      attempt = await signIn();
    } catch (error) {
      if (error instanceof SignInRemovedError) {
        await this.auditRefusedLogin(event, authMethod, "sign-in removed during login", triedName);
        throw new H3Error(SIGN_IN_REMOVED_REFUSAL);
      }
      if (!(error instanceof PlaceholderAlreadyBoundError)) throw error;
      await this.auditRefusedLogin(
        event,
        authMethod,
        "placeholder bound by another login",
        triedName,
      );
      throw new H3Error(BIND_RACE_REFUSAL);
    }

    if (attempt.sessionId === null) {
      const { result } = attempt;
      if (result.outcome === "connectRequired") {
        await this.auditRefusedLogin(event, authMethod, "login must be connected", triedName, {
          userId: result.userId,
        });
        await holdConnectPrompt(event, login, result.userId);
        throw new ConnectPromptError(CONNECT_REQUIRED_REFUSAL);
      }
      const { reason, message } = REJECTION_REFUSALS[result.reason];
      await this.auditRefusedLogin(event, authMethod, reason, triedName);
      throw new H3Error(message);
    }

    const { result, sessionId } = attempt;
    if (result.role.demotionKept) await auditKeptDemotion(result.user, login);
    sessionService.setSessionCookie(event, sessionId);
    const session = { id: sessionId, authMethod };
    const connect = await finishHeldLoginConnect(event, result.user, session, attempt.held);
    return { sessionId, user: result.user, connect };
  }
}

async function auditKeptDemotion(user: User, login: ExternalLoginProfile) {
  logger.warning({
    service: "auth",
    message: `Kept the Admin role of ${user.email}: the ${login.kind} group mappings would leave no administrator able to sign in`,
  });
  await audit(SYSTEM, {
    action: "user.role.change",
    outcome: "denied",
    target: accountTarget(user),
    detail: {
      from: { UserRoleId: ADMIN_ROLE_ID },
      to: { UserRoleId: login.grantedRoleId },
      appliedBy: `${login.kind} group mappings`,
      reason: "lockout guard",
    },
  });
}
