import { z } from "zod";
import { Identity } from "~/db/models";
import { summarizeIdentities } from "~/server/auth/identitySummary";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { loadAuthConfig } from "~/server/utils/config/authConfig";
import { UserIdSchema } from "~/server/utils/validation/fields";

const ParamsSchema = z.object({ id: UserIdSchema }).strict();

const LISTED_ATTRIBUTES = [
  "id",
  "kind",
  "providerUid",
  "externalKey",
  "secret",
  "placeholder",
  "placeholderEmail",
  "pinnedProviderUids",
  "lastLogin",
];

export default defineEventHandler(async (event) => {
  const { id } = parseOrThrow(ParamsSchema, event.context.params ?? {}, { event, root: "params" });
  await requireSelfOrAdmin(event, id);

  const identities = await Identity.findAll({
    where: { UserId: id },
    attributes: LISTED_ATTRIBUTES,
    order: [["id", "ASC"]],
  });
  const summaries = summarizeIdentities(identities, await loadAuthConfig());
  return summaries.map((summary, index) => ({
    ...summary,
    placeholderEmail: identities[index].placeholderEmail,
    lastLogin: identities[index].lastLogin,
  }));
});
