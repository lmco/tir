import { getCookie } from "h3";
import { dropProfileConnect } from "~/server/auth/identityConnect";
import { clearAuthCookie, PROFILE_CONNECT_COOKIE } from "~/server/utils/authCookies";

export default defineEventHandler(async (event) => {
  const { user } = await requireSessionUser(event);
  const token = getCookie(event, PROFILE_CONNECT_COOKIE);
  await sequelize.transaction((transaction) => dropProfileConnect(token, user.id, transaction));
  clearAuthCookie(event, PROFILE_CONNECT_COOKIE);
  return { success: true };
});
