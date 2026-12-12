import { z } from "zod";
import { User } from "~/db/models";
import { audit } from "~/server/audit/audit";
import { lockAccountForCaller } from "~/server/auth/accountLock";
import { attachPlaceholder, type AttachRefusal } from "~/server/auth/accountCreation";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { loadAuthConfig } from "~/server/utils/config/authConfig";
import { UserIdSchema } from "~/server/utils/validation/fields";

const ParamsSchema = z.object({ id: UserIdSchema }).strict();
const BodySchema = z
  .object({
    providerUid: z.string().min(1, { message: "Choose a sign-in provider." }),
    email: z.string().min(1).optional(),
  })
  .strict();

type Refusal = { statusCode: number; statusMessage: string };

const REFUSALS: Record<AttachRefusal["reason"], Refusal> = {
  heldByAnAccount: { statusCode: 409, statusMessage: "Sorry, this email is taken" },
  heldByAPlaceholder: {
    statusCode: 409,
    statusMessage: "This email is held by a sign-in of another account.",
  },
  unknownProvider: { statusCode: 400, statusMessage: "Unknown sign-in provider." },
  providerDisabled: { statusCode: 400, statusMessage: "This sign-in provider is turned off." },
  providerAlreadyHeld: {
    statusCode: 400,
    statusMessage: "This account already has a sign-in through this provider.",
  },
};

export default defineEventHandler(async (event) => {
  const admin = await requireAdmin(event);
  const { id } = parseOrThrow(ParamsSchema, event.context.params ?? {}, { event, root: "params" });
  const body = parseOrThrow(BodySchema, await readBody(event), { event, root: "body" });
  const config = await loadAuthConfig();

  const identity = await sequelize.transaction(async (transaction) => {
    await lockAccountForCaller(event, admin.user, id, transaction);
    const user = await User.findByPk(id, { attributes: ["id", "email"], transaction });
    if (!user) throw createError({ statusCode: 404, statusMessage: "User not found." });

    const placeholder = { providerUid: body.providerUid, email: body.email ?? user.email };
    const attach = await attachPlaceholder(user.id, placeholder, config, transaction);
    if (attach.outcome === "refused") throw createError(REFUSALS[attach.reason]);

    await audit(
      event,
      {
        action: "identity.attach",
        outcome: "success",
        target: {
          type: "Identity",
          id: attach.identity.id,
          label: user.email,
          affectedUserId: user.id,
        },
        detail: {
          kind: attach.identity.kind,
          providerUid: placeholder.providerUid,
          placeholderEmail: placeholder.email,
        },
      },
      transaction,
    );
    return attach.identity;
  });

  return {
    id: identity.id,
    kind: identity.kind,
    placeholderEmail: identity.placeholderEmail,
    pinnedProviderUids: identity.pinnedProviderUids,
  };
});
