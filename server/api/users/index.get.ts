import { Identity, UserRole } from "../../../db/models";
import { User } from "../../../db/models/user";
import { summarizeIdentities } from "~/server/auth/identitySummary";
import { loadAuthConfig } from "~/server/utils/config/authConfig";

const BASE_ATTRIBUTES = ["id", "firstName", "lastName", "email", "UserRoleId", "TimezoneId"];
const SUMMARIZED_IDENTITY_ATTRIBUTES = [
  "id",
  "kind",
  "providerUid",
  "externalKey",
  "secret",
  "placeholder",
  "pinnedProviderUids",
];

export default defineEventHandler(async (event) => {
  const checkResult = await userCheck(event, undefined, undefined, undefined);
  if (checkResult.UserRoleId !== 1) {
    return User.findAll({ attributes: BASE_ATTRIBUTES, include: [{ model: UserRole }] });
  }

  const users = await User.findAll({
    attributes: BASE_ATTRIBUTES,
    include: [{ model: UserRole }, { model: Identity, attributes: SUMMARIZED_IDENTITY_ATTRIBUTES }],
  });
  const config = await loadAuthConfig();
  return users.map((user) => {
    const listed = user.toJSON() as Record<string, any>;
    delete listed.Identities;
    return { ...listed, identities: summarizeIdentities(user.Identities ?? [], config) };
  });
});
