import { getCookie } from "h3";
import { z } from "zod";
import { confirmProfileConnect } from "~/server/auth/connectFlow";
import { ConnectRefusedError } from "~/server/auth/connectPromptError";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { clearAuthCookie, PROFILE_CONNECT_COOKIE } from "~/server/utils/authCookies";
import { PROFILE_CONNECT_OUTCOMES, type ProfileConnectOutcome } from "~/utils/identityConnect";

const answer = (outcome: ProfileConnectOutcome, success: boolean) => ({
  success,
  outcome,
  message: PROFILE_CONNECT_OUTCOMES[outcome],
});

const ConfirmSchema = z.object({ holdId: z.string().regex(/^[0-9a-f]{64}$/) }).strict();

const HOLD_KEPT = new Set<ProfileConnectOutcome>(["bindRace", "holdChanged"]);

export default defineEventHandler(async (event) => {
  const { user } = await requireSessionUser(event);
  const { holdId } = parseOrThrow(ConfirmSchema, await readBody(event), { event, root: "body" });
  const token = getCookie(event, PROFILE_CONNECT_COOKIE);
  try {
    const outcome = await confirmProfileConnect(event, { token, holdId }, user);
    clearAuthCookie(event, PROFILE_CONNECT_COOKIE);
    return answer(outcome, true);
  } catch (error) {
    if (!(error instanceof ConnectRefusedError)) throw error;
    if (!HOLD_KEPT.has(error.outcome)) clearAuthCookie(event, PROFILE_CONNECT_COOKIE);
    return answer(error.outcome, false);
  }
});
