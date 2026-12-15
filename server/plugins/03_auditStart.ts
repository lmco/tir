import { signalReady, waitForSignal } from "../utils/startupSync";
import { audit, SYSTEM } from "~/server/audit/audit";
import { auditSettings } from "~/server/audit/settings";

export default defineNitroPlugin(async () => {
  await waitForSignal("logOutputs");
  try {
    const { failurePolicy, trustedProxyDepth } = auditSettings();
    await audit(SYSTEM, {
      action: "app.start",
      outcome: "success",
      detail: { failurePolicy, trustedProxyDepth },
    });
  } finally {
    signalReady("db");
  }
});
