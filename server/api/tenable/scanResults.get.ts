import { listTenableScResults } from "../../utils/tenableSc";
import { requireTenableScImportAccess, tenableScHttpError } from "../../utils/tenableScRoutes";

export default defineEventHandler(async (event) => {
  const query = getQuery(event);
  await requireTenableScImportAccess(event, query.boundaryId);
  const days = query.days === undefined ? 30 : Number(query.days);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    throw createError({
      statusCode: 400,
      statusMessage: "days must be a whole number from 1 to 365.",
    });
  }
  try {
    return await listTenableScResults(days);
  } catch (error) {
    throw tenableScHttpError(error);
  }
});
