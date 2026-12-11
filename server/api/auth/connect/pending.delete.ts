import { deleteCookie, getCookie } from "h3";
import { CONNECT_COOKIE } from "~/server/utils/authCookies";
import { dropPendingConnect } from "~/server/auth/identityConnect";

export default defineEventHandler(async (event) => {
  const token = getCookie(event, CONNECT_COOKIE);
  await sequelize.transaction((transaction) => dropPendingConnect(token, transaction));
  deleteCookie(event, CONNECT_COOKIE, { path: "/" });
  return { success: true };
});
