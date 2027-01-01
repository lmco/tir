import { z } from "zod";
import { getCompanyRollup } from "~/server/utils/companyRollup";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { TierIdSchema } from "~/server/utils/validation/fields";

const ParamsSchema = z.object({ tierId: TierIdSchema }).strict();

export default defineEventHandler(async (event) => {
  const { tierId } = parseOrThrow(ParamsSchema, event.context.params ?? {}, {
    event,
    root: "params",
  });

  return await getCompanyRollup(event, tierId);
});
