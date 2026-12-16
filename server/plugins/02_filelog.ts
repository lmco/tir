import { signalReady, waitForSignal } from "../utils/startupSync";
import { canReadWrite } from "~/server/utils/file";
import { Logger, logger } from "~/server/utils/logger";

export default defineNitroPlugin(async () => {
  await waitForSignal("dbMigrated");
  try {
    const { fileLogEnabled, logPath } = await Logger.applySavedAtStart();
    if (fileLogEnabled && !canReadWrite(logPath)) {
      logger.error({
        service: "logger",
        message: `Insufficient Permissions to read/write to ${logPath}`,
      });
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.error({ service: "logger", message: `A saved log output was not applied: ${reason}` });
  } finally {
    signalReady("logOutputs");
  }
});
