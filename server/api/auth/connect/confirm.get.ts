import { getCookie } from "h3";
import { heldProfileConnectFor } from "~/server/auth/connectFlow";
import { PROFILE_CONNECT_COOKIE } from "~/server/utils/authCookies";

export default defineEventHandler(async (event) => {
  const { user } = await requireSessionUser(event);
  const pending = await heldProfileConnectFor(
    event,
    getCookie(event, PROFILE_CONNECT_COOKIE),
    user,
  );
  return { pending };
});
