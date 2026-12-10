import {
  saveAuthConfig,
  loadAuthConfig,
  hasEnabledProvider,
  providersNeedingSecretReentry,
  providerChanges,
  providerUid,
} from "~/server/utils/config/authConfig";
import {
  validateAuthConfigInput,
  AuthConfigValidationError,
} from "~/server/utils/config/validateAuthConfig";
import { getAuthServiceManager } from "~/server/auth/authServiceManager";
import { LOCKOUT_REFUSAL } from "~/server/auth/signInMethod";
import { signInAvailability } from "~/server/auth/identityGuard";
import { changeLocksOut } from "~/server/auth/identityGuardState";
import { withLockoutGuardLock } from "~/server/auth/lockoutGuardLock";
import { audit } from "~/server/audit/audit";

function availabilityDetail(config: Parameters<typeof signInAvailability>[0]) {
  const { local, providerUids } = signInAvailability(config);
  return { local, providerUids: [...providerUids].sort() };
}

export default defineEventHandler(async (event) => {
  await requireAdmin(event);

  let input;
  try {
    input = validateAuthConfigInput(await readBody(event));
  } catch (error) {
    if (!(error instanceof AuthConfigValidationError)) throw error;
    throw createError({ statusCode: 400, message: error.message });
  }

  // The stored configuration and the Admins are read under the lock, so this save and a
  // concurrent demotion cannot each pass the check on the other's old state.
  await withLockoutGuardLock(async () => {
    const current = await loadAuthConfig();
    // A save keeps the stored value of any field the request leaves out, so the checks must too.
    const overStored = <T extends { id: string }>(stored: T[], sent?: T[]) =>
      sent?.map((p) => ({ ...stored.find((s) => s.id === p.id), ...p })) ?? stored;
    const resulting = {
      ...current,
      ...input,
      local: { ...current.local, ...input.local },
      ldap: overStored(current.ldap, input.ldap),
      oidc: overStored(current.oidc, input.oidc),
      oauth: overStored(current.oauth, input.oauth),
    };
    if (!hasEnabledProvider(resulting)) {
      throw createError({
        statusCode: 400,
        message: "At least one authentication provider must be enabled.",
      });
    }

    const change = { type: "signInSettingsSaved", config: resulting } as const;
    const locksOut = await sequelize.transaction((transaction) =>
      changeLocksOut(change, current, transaction),
    );
    if (locksOut) {
      await audit(event, {
        action: "provider.update",
        outcome: "denied",
        target: { type: "AuthProvider" },
        detail: {
          reason: "lockout guard",
          from: availabilityDetail(current),
          to: availabilityDetail(resulting),
        },
      });
      throw createError({ statusCode: 400, message: LOCKOUT_REFUSAL });
    }

    const reentry = await providersNeedingSecretReentry(input);
    if (reentry.length > 0) {
      throw createError({
        statusCode: 400,
        message: `Re-enter the password or client secret for ${reentry.join(", ")}: the server address, client identity or TLS settings changed.`,
      });
    }

    const changes = providerChanges(current, input);
    await sequelize.transaction(async (transaction) => {
      await saveAuthConfig(input, transaction);
      for (const { action, kind, id, uid, label, detail } of changes) {
        const savedUid = uid ?? (kind === "local" ? id : await providerUid(kind, id, transaction));
        await audit(
          event,
          {
            action,
            outcome: "success",
            target: { type: "AuthProvider", id: savedUid, label },
            detail,
          },
          transaction,
        );
      }
    });
  });

  const newConfig = await loadAuthConfig();

  const auth = getAuthServiceManager();
  await auth.reload(newConfig);

  return { success: true };
});
