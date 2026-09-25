import { loadAuthConfig } from "~/server/utils/config/authConfig";

export default defineEventHandler(async (event) => {
  const checkResult = await requireSessionUser(event);
  if (checkResult.UserRoleId !== 1) {
    throw createError({ statusCode: 403, statusMessage: "Administrator role required." });
  }

  const settings = await loadAuthConfig();

  return settings;
});
