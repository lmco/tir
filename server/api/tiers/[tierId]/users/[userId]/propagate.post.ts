import { z } from "zod";
import { requirePropagationActor, runPropagation } from "~/server/utils/memberPropagation";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { TierIdSchema, UserIdSchema } from "~/server/utils/validation/fields";

const ParamsSchema = z.object({ tierId: TierIdSchema, userId: UserIdSchema }).strict();
const BodySchema = z.object({ planId: z.string().regex(/^[0-9a-f]{64}$/) }).strict();

export default defineEventHandler(async (event) => {
  const { tierId, userId } = parseOrThrow(ParamsSchema, event.context.params ?? {}, {
    event,
    root: "params",
  });
  const body = parseOrThrow(BodySchema, await readBody(event), { event, root: "body" });

  const actor = await requirePropagationActor(event);

  return runPropagation(event, actor, tierId, userId, body.planId);
});
