import { checkTenableSc, tenableScConfigured, TenableScError } from "../../utils/tenableSc";
import { requireTenableScImportAccess } from "../../utils/tenableScRoutes";

export default defineEventHandler(async (event) => {
  await requireTenableScImportAccess(event, getQuery(event).boundaryId);
  if (!tenableScConfigured()) {
    return { configured: false };
  }
  try {
    const { version } = await checkTenableSc();
    return { configured: true, reachable: true, version };
  } catch (error) {
    if (!(error instanceof TenableScError)) {
      throw error;
    }
    const answered = ["refused", "bad-response"].includes(error.kind);
    return { configured: true, reachable: answered, error: error.message, kind: error.kind };
  }
});
