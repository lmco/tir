import { z } from "zod";
import { getCompanyRollup, requireRoleOnCompanyOrAdmin } from "~/server/utils/companyRollup";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { TierIdSchema } from "~/server/utils/validation/fields";

const ParamsSchema = z.object({ tierId: TierIdSchema }).strict();

export default defineEventHandler(async (event) => {
  const { tierId } = parseOrThrow(ParamsSchema, event.context.params ?? {}, {
    event,
    root: "params",
  });

  const userId = await requireRoleOnCompanyOrAdmin(event, tierId);

  return getCompanyRollup(event, userId, tierId);
});
