import { useNotificationStore } from "~/stores/NotificationStore";
import type { ApiErrorData } from "~/types/apiError";

interface ApiRequestParams {
  url: string;
  method?: "GET" | "POST" | "PUT" | "DELETE";
  headers?: Record<string, string>;
  body?: any;
  label?: string;
}

interface ErrorBody {
  data?: ApiErrorData;
  message?: string;
}

const SHORT_TEXT_LIMIT = 200;

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

export async function readErrorBody(response: Response): Promise<ErrorBody> {
  const text = await response.text().catch(() => "");
  const body = parseJson(text);
  if (!body) {
    const trimmed = text.trim();
    const isShortPlainText =
      trimmed && trimmed.length < SHORT_TEXT_LIMIT && !trimmed.startsWith("<");
    return { message: isShortPlainText ? trimmed : undefined };
  }

  const candidate = body.data as Partial<ApiErrorData> | undefined;
  const data = typeof candidate?.code === "string" ? (candidate as ApiErrorData) : undefined;
  return {
    data,
    message:
      nonEmptyString(data?.message) ??
      nonEmptyString(body.statusMessage) ??
      nonEmptyString(body.message),
  };
}

async function apiRequest(params: ApiRequestParams): Promise<Response> {
  const headers: Record<string, string> = { ...params.headers };
  if (params.body !== undefined) headers["Content-Type"] ??= "application/json";

  const notificationStore = useNotificationStore();

  let response: Response;
  try {
    response = await fetch(params.url, {
      method: params.method || "GET",
      headers,
      body: params.body !== undefined ? JSON.stringify(params.body) : undefined,
    });
  } catch (error) {
    notificationStore.addNotification({
      type: "error",
      title: "Network Error",
      message: params.label
        ? `${params.label} failed. The server could not be reached.`
        : "Could not reach the server.",
    });
    throw error;
  }

  if (!response.ok) {
    const errorBody = await readErrorBody(response);
    const data = errorBody.data;
    const message =
      errorBody.message ??
      (params.label
        ? `${params.label} failed (${response.status}).`
        : response.statusText || `Request failed (${response.status}).`);
    const requestId = data?.requestId ?? response.headers.get("x-request-id") ?? undefined;
    const isServerError = response.status >= 500;
    switch (data?.code) {
      case "VALIDATION_ERROR":
        notificationStore.addNotification({
          type: "error",
          title: "Validation Error",
          message: [message, ...(data.issues ?? []).map((issue) => issue.message)].join(" "),
        });
        break;
      case "UNAUTHORIZED":
        notificationStore.addNotification({
          type: "error",
          title: "Unauthorized",
          message,
        });
        break;
      case "FORBIDDEN":
        notificationStore.addNotification({
          type: "error",
          title: "Forbidden",
          message,
        });
        break;
      case "NOT_FOUND":
        notificationStore.addNotification({
          type: "error",
          title: "Not Found",
          message,
        });
        break;
      case "CONFLICT":
        notificationStore.addNotification({
          type: "error",
          title: "Conflict",
          message,
        });
        break;
      case "INTERNAL_ERROR":
        notificationStore.addNotification({
          type: "error",
          title: "Internal Error",
          message: requestId ? `Request ID: ${requestId}` : message,
          persistent: true,
        });
        break;
      case "UPSTREAM_ERROR":
        notificationStore.addNotification({
          type: "error",
          title: "Upstream Error",
          message: requestId ? `Request ID: ${requestId}` : message,
          persistent: true,
        });
        break;
      default:
        notificationStore.addNotification({
          type: "error",
          title: "An Error Occurred",
          message: isServerError && requestId ? `${message} Request ID: ${requestId}` : message,
          persistent: isServerError && Boolean(requestId),
        });
        break;
    }

    throw new Error(`API request failed with status ${response.status}`);
  }

  return response;
}

export default apiRequest;
