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

const HOLD_KEPT = new Set<ProfileConnectOutcome>(["bindRace"]);

export default defineEventHandler(async (event) => {
  const { user } = await requireSessionUser(event);
  const token = getCookie(event, PROFILE_CONNECT_COOKIE);
  try {
    const outcome = await confirmProfileConnect(event, token, user);
    clearAuthCookie(event, PROFILE_CONNECT_COOKIE);
    return answer(outcome, true);
  } catch (error) {
    if (!(error instanceof ConnectRefusedError)) throw error;
    if (!HOLD_KEPT.has(error.outcome)) clearAuthCookie(event, PROFILE_CONNECT_COOKIE);
    return answer(error.outcome, false);
  }
});
