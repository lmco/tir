import { z } from "zod";
import { planPropagation, requirePropagationActor } from "~/server/utils/memberPropagation";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { TierIdSchema, UserIdSchema } from "~/server/utils/validation/fields";

const ParamsSchema = z.object({ tierId: TierIdSchema, userId: UserIdSchema }).strict();

export default defineEventHandler(async (event) => {
  const { tierId, userId } = parseOrThrow(ParamsSchema, event.context.params ?? {}, {
    event,
    root: "params",
  });

  const actor = await requirePropagationActor(event);

  return planPropagation(actor, tierId, userId, { requestId: event.context.requestId });
});
