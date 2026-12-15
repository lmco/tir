import { logger } from "~/server/utils/logger";
import type { ApiErrorData } from "~/types/apiError";

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook("error", (error, context) => {
    const statusCode = error?.statusCode;
    const isClientError = typeof statusCode === "number" && statusCode < 500;
    const event = context?.event;
    const where = event ? `${event.method} ${event.path}` : "unknown route";
    const requestId = event?.context?.requestId;

    if (isClientError) {
      const apiError = (error as { data?: Partial<ApiErrorData> })?.data;
      if (!apiError?.code) return;
      // Structured errors hand the caller a request id, so the log needs a line carrying it.
      logger.info({
        service: "api-error",
        requestId,
        message: `${where} ${statusCode} ${apiError.code}: ${apiError.message ?? ""}`.trim(),
      });
      return;
    }

    logger.error({
      service: "nitro-error",
      requestId,
      message: `Unhandled error on ${where} ${statusCode ?? ""}: ${error?.message || error}`.trim(),
    });
  });
});
