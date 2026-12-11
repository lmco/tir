import { getCookie } from "h3";
import { confirmProfileConnect } from "~/server/auth/connectFlow";
import { ConnectRefusedError } from "~/server/auth/connectPromptError";
import { clearAuthCookie, PROFILE_CONNECT_COOKIE } from "~/server/utils/authCookies";
import { PROFILE_CONNECT_OUTCOMES, type ProfileConnectOutcome } from "~/utils/identityConnect";

const answer = (outcome: ProfileConnectOutcome, success: boolean) => ({
  success,
  outcome,
  message: PROFILE_CONNECT_OUTCOMES[outcome],
});

export default defineEventHandler(async (event) => {
  const { user } = await requireSessionUser(event);
  const token = getCookie(event, PROFILE_CONNECT_COOKIE);
  clearAuthCookie(event, PROFILE_CONNECT_COOKIE);
  try {
    return answer(await confirmProfileConnect(event, token, user), true);
  } catch (error) {
    if (error instanceof ConnectRefusedError) return answer(error.outcome, false);
    throw error;
  }
});
