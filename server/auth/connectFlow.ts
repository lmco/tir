import { deleteCookie, getCookie, setCookie, type H3Event } from "h3";
import type { Transaction } from "sequelize";
import { User } from "../../db/models";
import {
  BindNeedsLockError,
  PlaceholderAlreadyBoundError,
  type ExternalLoginProfile,
} from "./externalLogin";
import { lockSignedInAccount } from "./accountLock";
import {
  connectPendingLogin,
  connectSignedInLogin,
  holdPendingConnect,
  holdProfileConnect,
  profileConnectFor,
  takeProfileConnect,
  type HeldProfileConnect,
  type PendingConnectResult,
  type ProfileHoldResult,
  type SignedInConnectResult,
} from "./identityConnect";
import { decideConnectSession, type ConnectSessionRefusal } from "./connectDecision";
import { secretHash, type StartedConnect } from "./connectIntent";
import { ConnectRefusedError } from "./connectPromptError";
import { SESSION_COOKIE_NAME } from "./sessionService";
import { signInAvailability } from "./identityGuard";
import { withLockoutGuardLock } from "./lockoutGuardLock";
import { audit, setAuditActor, SYSTEM } from "~/server/audit/audit";
import { loadAuthConfig } from "~/server/utils/config/authConfig";
import {
  CONNECT_COOKIE,
  LOGIN_COOKIE_OPTIONS,
  PROFILE_CONNECT_COOKIE,
} from "~/server/utils/authCookies";
import type { AuthConfig } from "~/types/auth";
import type { HeldLoginOutcome, ProfileConnectOutcome } from "~/utils/identityConnect";

type Connected = Extract<PendingConnectResult, { outcome: "connected" }>;

type SignedOut = { outcome: "refused"; reason: "signedOut" };

type ThroughAttempt = SignedInConnectResult | SignedOut;

type HoldAttempt = ProfileHoldResult | SignedOut;

export interface SignedInPerson {
  user: { id: number; email: string };
  sessionId: string;
}

type LoginKey = Pick<ExternalLoginProfile, "kind" | "providerUid" | "externalKey">;

const identityTarget = (identityId: number, user: { id: number; email: string }) => ({
  type: "Identity",
  id: identityId,
  label: user.email,
  affectedUserId: user.id,
});

export async function holdConnectPrompt(
  event: H3Event,
  login: ExternalLoginProfile,
  userId: number,
): Promise<void> {
  const { token } = await User.sequelize!.transaction((transaction) =>
    holdPendingConnect(login, userId, transaction),
  );
  setCookie(event, CONNECT_COOKIE, token, { ...LOGIN_COOKIE_OPTIONS, maxAge: 600 });
}

export function connectHeldLogin(
  event: H3Event,
  userId: number,
  config: Partial<AuthConfig>,
  transaction: Transaction,
): Promise<PendingConnectResult> {
  return connectPendingLogin(getCookie(event, CONNECT_COOKIE), userId, config, transaction);
}

export async function auditHeldLoginConnected(
  event: H3Event,
  user: { id: number; email: string },
  session: { id: string; authMethod: string },
  connected: Connected,
  transaction: Transaction,
): Promise<void> {
  setAuditActor(event, user, session);
  const { identity, pending } = connected;
  await audit(
    event,
    {
      action: "identity.connect",
      outcome: "success",
      target: identityTarget(identity.id, user),
      detail: {
        kind: pending.kind,
        providerUid: pending.providerUid,
        externalKey: pending.externalKey,
        email: pending.email,
        through: "connect prompt",
      },
    },
    transaction,
  );
}

export async function finishHeldLoginConnect(
  event: H3Event,
  user: { id: number; email: string },
  session: { id: string; authMethod: string },
  result: PendingConnectResult | null,
): Promise<HeldLoginOutcome | null> {
  if (getCookie(event, CONNECT_COOKIE)) deleteCookie(event, CONNECT_COOKIE, { path: "/" });
  if (!result || result.outcome === "none") return null;
  if (result.outcome !== "refused") return result.outcome;
  setAuditActor(event, user, session);
  const { pending } = result;
  await audit(event, {
    action: "identity.connect",
    outcome: "denied",
    target: { type: "User", id: pending.UserId, affectedUserId: pending.UserId },
    relatedUserId: user.id,
    detail: {
      kind: pending.kind,
      providerUid: pending.providerUid,
      externalKey: pending.externalKey,
      email: pending.email,
      through: "connect prompt",
      reason: result.reason,
    },
  });
  return result.reason;
}

async function auditProfileConnected(
  event: H3Event,
  user: { id: number; email: string },
  login: LoginKey,
  result: SignedInConnectResult,
  transaction: Transaction,
) {
  if (result.outcome !== "connected" && result.outcome !== "bound") return;
  await audit(
    event,
    {
      action: "identity.connect",
      outcome: "success",
      target: identityTarget(result.identity.id, user),
      detail: {
        kind: login.kind,
        providerUid: login.providerUid,
        externalKey: login.externalKey,
        through: "profile",
        boundPlaceholder: result.outcome === "bound",
      },
    },
    transaction,
  );
}

async function bindingUnderLockoutGuardLock<T>(
  attempt: (underLockoutGuardLock: boolean) => Promise<T>,
): Promise<T> {
  try {
    return await attempt(false).catch((error) => {
      if (!(error instanceof BindNeedsLockError)) throw error;
      return withLockoutGuardLock(() => attempt(true));
    });
  } catch (error) {
    if (!(error instanceof PlaceholderAlreadyBoundError)) throw error;
    throw new ConnectRefusedError("bindRace");
  }
}

export async function connectSignedInThrough(
  event: H3Event,
  login: ExternalLoginProfile,
  requireVerifiedEmail: boolean,
  person: { user: { id: number; email: string }; sessionId: string | undefined },
): Promise<Exclude<SignedInConnectResult, { outcome: "refused" }>> {
  const { user, sessionId } = person;
  const result = await bindingUnderLockoutGuardLock(async (underLockoutGuardLock) => {
    const available = signInAvailability(await loadAuthConfig());
    return User.sequelize!.transaction(async (transaction): Promise<ThroughAttempt> => {
      if (!(await lockSignedInAccount(user.id, sessionId, transaction))) {
        return { outcome: "refused", reason: "signedOut" };
      }
      const settings = { requireVerifiedEmail, available, underLockoutGuardLock };
      const result = await connectSignedInLogin(user.id, login, settings, transaction);
      await auditProfileConnected(event, user, login, result, transaction);
      return result;
    });
  });

  if (result.outcome !== "refused") return result;
  await auditProfileConnectRefused(event, user, login, result.reason);
  throw new ConnectRefusedError(result.reason);
}

function auditProfileConnectRefused(
  event: H3Event,
  user: { id: number; email: string },
  login: LoginKey,
  reason: string,
) {
  return audit(event, {
    action: "identity.connect",
    outcome: "denied",
    target: { type: "User", id: user.id, label: user.email, affectedUserId: user.id },
    detail: {
      kind: login.kind,
      providerUid: login.providerUid,
      externalKey: login.externalKey,
      through: "profile",
      reason,
    },
  });
}

export function sessionHashOf(event: H3Event): string | null {
  const sessionId = getCookie(event, SESSION_COOKIE_NAME);
  return sessionId ? secretHash(sessionId) : null;
}

const profilePath = (user: { email: string }, outcome: string) =>
  `/profile/${encodeURIComponent(user.email)}?connect=${outcome}`;

function callbackRefusal(
  started: StartedConnect | null,
  current: SignedInPerson | null,
): ConnectSessionRefusal | null {
  if (!started) return "expired";
  const signedIn = current && {
    userId: current.user.id,
    sessionHash: secretHash(current.sessionId),
  };
  const decision = decideConnectSession(started, signedIn, new Date());
  return decision.outcome === "refused" ? decision.reason : null;
}

export async function finishConnectCallback(
  event: H3Event,
  connect: { providerKey: string; started: StartedConnect | null },
  current: SignedInPerson | null,
  runCallback: () => Promise<{ connect?: string | null } | undefined>,
): Promise<string> {
  const { started } = connect;
  const refusal = callbackRefusal(started, current);
  if (refusal || !current) {
    const reason = refusal ?? "otherSession";
    const userId = started?.UserId ?? current?.user.id;
    await audit(current ? event : SYSTEM, {
      action: "identity.connect",
      outcome: "denied",
      target: { type: "User", id: userId, affectedUserId: userId },
      relatedUserId: current?.user.id,
      detail: {
        providerKey: started?.providerKey ?? connect.providerKey,
        through: "profile",
        reason,
      },
    });
    return current ? profilePath(current.user, reason) : "/";
  }

  event.context.connectFor = { sessionId: current.sessionId, user: current.user, confirm: true };
  const outcome = await runCallback().then(
    (result) => result?.connect ?? "failed",
    (error) => {
      if (error instanceof ConnectRefusedError) return error.outcome;
      logger.error({ service: "auth", message: `Connect callback error: ${error?.message}` });
      return "failed";
    },
  );
  return profilePath(current.user, outcome);
}

export async function holdSignedInConnect(
  event: H3Event,
  login: ExternalLoginProfile,
  requireVerifiedEmail: boolean,
  person: SignedInPerson,
): Promise<"confirm" | "alreadyConnected"> {
  const available = signInAvailability(await loadAuthConfig());
  const held = await User.sequelize!.transaction(async (transaction): Promise<HoldAttempt> => {
    if (!(await lockSignedInAccount(person.user.id, person.sessionId, transaction))) {
      return { outcome: "refused", reason: "signedOut" };
    }
    return holdProfileConnect(
      { userId: person.user.id, sessionHash: secretHash(person.sessionId) },
      login,
      { requireVerifiedEmail, available },
      transaction,
    );
  });
  if (held.outcome === "alreadyConnected") return "alreadyConnected";
  if (held.outcome === "held") {
    setCookie(event, PROFILE_CONNECT_COOKIE, held.token, { ...LOGIN_COOKIE_OPTIONS, maxAge: 600 });
    return "confirm";
  }
  await auditProfileConnectRefused(event, person.user, login, held.reason);
  throw new ConnectRefusedError(held.reason);
}

function sessionRefusal(
  event: H3Event,
  started: Parameters<typeof decideConnectSession>[0],
  user: { id: number },
): ConnectSessionRefusal | null {
  const sessionHash = sessionHashOf(event);
  const signedIn = sessionHash ? { userId: user.id, sessionHash } : null;
  const decision = decideConnectSession(started, signedIn, new Date());
  return decision.outcome === "refused" ? decision.reason : null;
}

function configuredProvider(config: Partial<AuthConfig>, providerUid: string) {
  const providers = [...(config.oidc ?? []), ...(config.oauth ?? [])];
  return providers.find((candidate) => candidate.uid === providerUid) ?? null;
}

export async function heldProfileConnectFor(
  event: H3Event,
  token: string | undefined,
  user: { id: number },
) {
  const held = await User.sequelize!.transaction((transaction) =>
    profileConnectFor(token, transaction),
  );
  if (!held || sessionRefusal(event, held, user)) return null;
  const provider = configuredProvider(await loadAuthConfig(), held.providerUid);
  return {
    holdId: held.holdId,
    kind: held.kind,
    providerLabel: provider?.label ?? null,
    email: held.email,
    expiresAt: held.expiresAt,
  };
}

type ConfirmAttempt =
  | {
      outcome: "unusable";
      reason: ConnectSessionRefusal | "holdChanged" | "signedOut";
      held: HeldProfileConnect | null;
    }
  | (SignedInConnectResult & { held: HeldProfileConnect });

export async function confirmProfileConnect(
  event: H3Event,
  held: { token: string | undefined; holdId: string },
  user: { id: number; email: string },
): Promise<ProfileConnectOutcome> {
  const { token, holdId } = held;
  const attempt = await bindingUnderLockoutGuardLock(async (underLockoutGuardLock) => {
    const config = await loadAuthConfig();
    const available = signInAvailability(config);
    return User.sequelize!.transaction(async (transaction): Promise<ConfirmAttempt> => {
      const sessionId = getCookie(event, SESSION_COOKIE_NAME);
      if (!(await lockSignedInAccount(user.id, sessionId, transaction))) {
        return { outcome: "unusable", reason: "signedOut", held: null };
      }
      const shown = await profileConnectFor(token, transaction);
      if (shown && shown.holdId !== holdId) {
        return { outcome: "unusable", reason: "holdChanged", held: shown };
      }
      const held = await takeProfileConnect(token, transaction);
      const refusal = held ? sessionRefusal(event, held, user) : "expired";
      if (!held || refusal) return { outcome: "unusable", reason: refusal ?? "expired", held };

      const provider = configuredProvider(config, held.providerUid);
      const requireVerifiedEmail = provider?.requireVerifiedEmail ?? true;
      const settings = { requireVerifiedEmail, available, underLockoutGuardLock };
      const result = await connectSignedInLogin(user.id, held.login, settings, transaction);
      await auditProfileConnected(event, user, held.login, result, transaction);
      return { ...result, held };
    });
  });

  if (attempt.outcome === "refused") {
    await auditProfileConnectRefused(event, user, attempt.held.login, attempt.reason);
    throw new ConnectRefusedError(attempt.reason);
  }
  if (attempt.outcome === "unusable") {
    const { reason, held } = attempt;
    await audit(event, {
      action: "identity.connect",
      outcome: "denied",
      target: {
        type: "User",
        id: held?.UserId ?? user.id,
        affectedUserId: held?.UserId ?? user.id,
      },
      relatedUserId: user.id,
      detail: {
        ...(held && {
          kind: held.kind,
          providerUid: held.providerUid,
          externalKey: held.externalKey,
          email: held.email,
        }),
        through: "profile",
        reason,
      },
    });
    throw new ConnectRefusedError(reason);
  }
  return attempt.outcome;
}
