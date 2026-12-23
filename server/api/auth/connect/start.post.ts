import { getCookie } from "h3";
import { z } from "zod";
import { lockSignedInAccount } from "~/server/auth/accountLock";
import { recordConnectIntent } from "~/server/auth/connectIntent";
import { startProviderRedirect } from "~/server/auth/providerRedirect";
import { SESSION_COOKIE_NAME } from "~/server/auth/sessionService";
import { parseOrThrow } from "~/server/utils/apiValidation";

const StartSchema = z.object({
  kind: z.enum(["oidc", "oauth"]),
  provider: z.string().min(1).optional(),
});

export default defineEventHandler(async (event) => {
  const { user } = await requireSessionUser(event);
  const { kind, provider } = parseOrThrow(StartSchema, await readBody(event), {
    event,
    root: "body",
  });
  const sessionId = getCookie(event, SESSION_COOKIE_NAME);
  if (!sessionId) throw createError({ statusCode: 401, statusMessage: "Sign in again." });

  let started: Awaited<ReturnType<typeof startProviderRedirect>>;
  try {
    started = await startProviderRedirect(event, kind, provider, "connect");
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    throw createError({ statusCode: 400, statusMessage: message || "Unknown provider." });
  }
  if (!started) {
    throw createError({ statusCode: 400, statusMessage: "The provider did not start a sign-in." });
  }

  const { state, providerKey, redirect } = started;
  await sequelize.transaction(async (transaction) => {
    if (!(await lockSignedInAccount(user.id, sessionId, transaction))) {
      throw createError({ statusCode: 401, statusMessage: "Sign in again." });
    }
    await recordConnectIntent({ state, userId: user.id, sessionId, providerKey }, transaction);
  });
  return { url: redirect };
});
