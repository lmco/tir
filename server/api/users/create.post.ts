import { Timezone } from "../../../db/models";
import { audit } from "~/server/audit/audit";
import { lockAccountForAdmin } from "~/server/auth/accountLock";
import {
  createAccountWithPassword,
  createAccountWithPlaceholder,
  type AccountCreationRefusal,
  type NewAccount,
} from "~/server/auth/accountCreation";
import { loadAuthConfig } from "~/server/utils/config/authConfig";

type Refusal = { statusCode: number; statusMessage: string };

const REFUSALS: Record<AccountCreationRefusal["reason"], Refusal> = {
  heldByAnAccount: { statusCode: 409, statusMessage: "Sorry, this email is taken" },
  heldByAPlaceholder: {
    statusCode: 409,
    statusMessage: "This email is held by a sign-in of another account.",
  },
  unknownProvider: { statusCode: 400, statusMessage: "Unknown sign-in provider." },
  providerDisabled: { statusCode: 400, statusMessage: "This sign-in provider is turned off." },
};

const DEFAULT_TIMEZONE_NAMES = ["Etc/UTC", "UTC"];

async function findDefaultTimezone() {
  const utc = await Timezone.findOne({
    where: { name: DEFAULT_TIMEZONE_NAMES },
    order: [["name", "ASC"]],
  });
  if (utc) {
    return utc;
  }
  return Timezone.findOne({ order: [["id", "ASC"]] });
}

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const { firstName, lastName, email, UserRoleId, TimezoneName, placeholder } = body;
  const checkResult = await requireSessionUser(event, undefined, undefined, undefined);
  if (checkResult.UserRoleId !== 1) {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }

  if (!body.email) {
    throw createError({
      statusCode: 400,
      statusMessage: "Email required.",
    });
  }

  const placeholderEmail = placeholder ? placeholder.email ?? email : undefined;
  if (placeholder && (typeof placeholderEmail !== "string" || !placeholderEmail)) {
    throw createError({ statusCode: 400, statusMessage: "Email required." });
  }

  const timezone = TimezoneName
    ? await Timezone.findOne({ where: { name: TimezoneName } })
    : await findDefaultTimezone();

  if (TimezoneName && !timezone) {
    throw createError({
      statusCode: 400,
      statusMessage: "Unknown time zone.",
    });
  }

  if (!timezone) {
    logger.error("No timezones are seeded, cannot create a user.");
    throw createError({
      statusCode: 500,
      statusMessage: "No timezones are available.",
    });
  }

  const violations = placeholder ? [] : await getPasswordViolations(body.password);
  if (violations.length > 0) {
    logger.info({
      service: "Auth",
      message: `Password validation failed for creating new user ${body.email}: ${violations.join(
        "; ",
      )}`,
    });

    throw createError({
      statusCode: 400,
      statusMessage: violations.join(" "),
    });
  }

  const config = useRuntimeConfig();

  if (!config.secret_key) {
    throw new Error("secret_key is not set.");
  }

  const SECRET_KEY = config.secret_key as string;
  const account: NewAccount = { firstName, lastName, email, UserRoleId, TimezoneId: timezone.id };
  const authConfig = placeholder ? await loadAuthConfig() : {};

  await sequelize.transaction(async (transaction) => {
    await lockAccountForAdmin(event, checkResult.user, checkResult.user.id, transaction);
    const creation = placeholder
      ? await createAccountWithPlaceholder(
          account,
          { providerUid: placeholder.providerUid, email: placeholderEmail as string },
          authConfig,
          transaction,
        )
      : await createAccountWithPassword(account, body.password, SECRET_KEY, transaction);
    if (creation.outcome === "refused") throw createError(REFUSALS[creation.reason]);

    const { user, identity } = creation;
    await audit(
      event,
      {
        action: "user.create",
        outcome: "success",
        target: { type: "User", id: user.id, label: email, affectedUserId: user.id },
        detail: {
          UserRoleId: user.UserRoleId,
          identity: { kind: identity.kind, pinnedProviderUids: identity.pinnedProviderUids },
        },
      },
      transaction,
    );
  });

  return null;
});
