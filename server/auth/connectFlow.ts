import { deleteCookie, getCookie, setCookie, type H3Event } from "h3";
import type { Transaction } from "sequelize";
import { User } from "../../db/models";
import {
  BindNeedsLockError,
  PlaceholderAlreadyBoundError,
  type ExternalLoginProfile,
} from "./externalLogin";
import {
  connectPendingLogin,
  connectSignedInLogin,
  holdPendingConnect,
  type PendingConnectResult,
  type SignedInConnectResult,
} from "./identityConnect";
import { ConnectRefusedError } from "./connectPromptError";
import { signInAvailability } from "./identityGuard";
import { withLockoutGuardLock } from "./lockoutGuardLock";
import { audit, setAuditActor } from "~/server/audit/audit";
import { loadAuthConfig } from "~/server/utils/config/authConfig";
import { CONNECT_COOKIE, LOGIN_COOKIE_OPTIONS } from "~/server/utils/authCookies";
import type { AuthConfig } from "~/types/auth";
import type { HeldLoginOutcome } from "~/utils/identityConnect";

type Connected = Extract<PendingConnectResult, { outcome: "connected" }>;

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

export async function connectSignedInThrough(
  event: H3Event,
  login: ExternalLoginProfile,
  requireVerifiedEmail: boolean,
  user: { id: number; email: string },
): Promise<SignedInConnectResult> {
  const attempt = async (underLockoutGuardLock: boolean) => {
    const available = signInAvailability(await loadAuthConfig());
    return User.sequelize!.transaction(async (transaction) => {
      const settings = { requireVerifiedEmail, available, underLockoutGuardLock };
      const result = await connectSignedInLogin(user.id, login, settings, transaction);
      if (result.outcome !== "connected" && result.outcome !== "bound") return result;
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
      return result;
    });
  };

  let result: SignedInConnectResult;
  try {
    result = await attempt(false).catch((error) => {
      if (!(error instanceof BindNeedsLockError)) throw error;
      return withLockoutGuardLock(() => attempt(true));
    });
  } catch (error) {
    if (!(error instanceof PlaceholderAlreadyBoundError)) throw error;
    throw new ConnectRefusedError("bindRace");
  }

  if (result.outcome !== "refused") return result;
  await audit(event, {
    action: "identity.connect",
    outcome: "denied",
    target: { type: "User", id: user.id, label: user.email, affectedUserId: user.id },
    detail: {
      kind: login.kind,
      providerUid: login.providerUid,
      externalKey: login.externalKey,
      through: "profile",
      reason: result.reason,
    },
  });
  throw new ConnectRefusedError(result.reason);
}
