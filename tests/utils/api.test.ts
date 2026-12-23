import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

import apiRequest, { readErrorBody } from "../../utils/api";
import { useNotificationStore } from "../../stores/NotificationStore";

function mockFetch(response: Response) {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function apiError(status: number, data: Record<string, unknown>) {
  return new Response(JSON.stringify({ statusCode: status, message: "status message", data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("apiRequest", () => {
  test("returns the Response so callers can read non-JSON bodies", async () => {
    mockFetch(new Response("Plugin ID,CVE\r\n1,CVE-1\r\n", { status: 200 }));

    const response = await apiRequest({ url: "/api/boundaries/1/exports/nessus" });
    const text = await (await response.blob()).text();

    expect(text).toBe("Plugin ID,CVE\r\n1,CVE-1\r\n");
  });

  test("sends a JSON body with a JSON content type", async () => {
    const fetchMock = mockFetch(new Response("{}", { status: 200 }));

    await apiRequest({ url: "/x", method: "POST", body: { a: 1 } });

    expect(fetchMock).toHaveBeenCalledWith("/x", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"a":1}',
    });
  });

  test("lists validation issues in the notification", async () => {
    mockFetch(
      apiError(400, {
        code: "VALIDATION_ERROR",
        message: "Invalid request.",
        issues: [{ path: "query.selectedHeaders", message: "No headers selected." }],
      }),
    );

    await expect(apiRequest({ url: "/x" })).rejects.toThrow("status 400");

    const [note] = useNotificationStore().queue;
    expect(note).toMatchObject({
      title: "Validation Error",
      message: "Invalid request. No headers selected.",
    });
  });

  test("shows only the server message for a validation error without issues", async () => {
    mockFetch(apiError(400, { code: "VALIDATION_ERROR", message: "Invalid request." }));

    await expect(apiRequest({ url: "/x" })).rejects.toThrow("status 400");

    expect(useNotificationStore().queue[0].message).toBe("Invalid request.");
  });

  test("titles a conflict as a conflict", async () => {
    mockFetch(apiError(409, { code: "CONFLICT", message: "Reopen the SCTM." }));

    await expect(apiRequest({ url: "/x" })).rejects.toThrow("status 409");

    expect(useNotificationStore().queue[0]).toMatchObject({
      title: "Conflict",
      message: "Reopen the SCTM.",
    });
  });

  test("keeps internal errors on screen with the request id", async () => {
    mockFetch(apiError(500, { code: "INTERNAL_ERROR", message: "boom", requestId: "req-123" }));

    await expect(apiRequest({ url: "/x" })).rejects.toThrow("status 500");

    const [note] = useNotificationStore().queue;
    expect(note).toMatchObject({
      title: "Internal Error",
      message: "boom Request ID: req-123",
      persistent: true,
    });
  });

  test("still notifies when the error body is not JSON", async () => {
    mockFetch(
      new Response("<html>502 Bad Gateway</html>", { status: 502, statusText: "Bad Gateway" }),
    );

    await expect(apiRequest({ url: "/x" })).rejects.toThrow("status 502");

    const [note] = useNotificationStore().queue;
    expect(note).toMatchObject({ title: "An Error Occurred", message: "Bad Gateway" });
  });

  test("notifies and rethrows when the request never reaches the server", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    await expect(apiRequest({ url: "/x" })).rejects.toThrow("Failed to fetch");

    const [note] = useNotificationStore().queue;
    expect(note).toMatchObject({ title: "Network Error", message: "Could not reach the server." });
  });

  test("falls back to the h3 message for errors without an api code", async () => {
    mockFetch(
      new Response(JSON.stringify({ statusCode: 400, message: "BoundaryId required." }), {
        status: 400,
      }),
    );

    await expect(apiRequest({ url: "/x" })).rejects.toThrow("status 400");

    const [note] = useNotificationStore().queue;
    expect(note).toMatchObject({ title: "An Error Occurred", message: "BoundaryId required." });
  });

  test("names the labelled action when the server cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    await expect(apiRequest({ url: "/x", label: "Nessus export" })).rejects.toThrow();

    const [note] = useNotificationStore().queue;
    expect(note.message).toBe("Nessus export failed. The server could not be reached.");
  });

  test("names the labelled action and status when the error body has no usable message", async () => {
    mockFetch(new Response("<html>502 Bad Gateway</html>", { status: 502 }));

    await expect(apiRequest({ url: "/x", label: "PPSM export" })).rejects.toThrow("status 502");

    const [note] = useNotificationStore().queue;
    expect(note.message).toBe("PPSM export failed (502).");
  });

  test("shows the server message instead of an undefined request id", async () => {
    mockFetch(apiError(500, { code: "INTERNAL_ERROR", message: "boom" }));

    await expect(apiRequest({ url: "/x" })).rejects.toThrow("status 500");

    const [note] = useNotificationStore().queue;
    expect(note).toMatchObject({ message: "boom", persistent: true });
  });

  test("keeps an uncoded server error on screen with the request id from the header", async () => {
    mockFetch(
      new Response(JSON.stringify({ statusCode: 500, message: "Workbook failed." }), {
        status: 500,
        headers: { "x-request-id": "req-header-1" },
      }),
    );

    await expect(apiRequest({ url: "/x" })).rejects.toThrow("status 500");

    expect(useNotificationStore().queue[0]).toMatchObject({
      title: "An Error Occurred",
      message: "Workbook failed. Request ID: req-header-1",
      persistent: true,
    });
  });

  test("uses the header request id when a coded server error has none in the body", async () => {
    const response = apiError(500, { code: "INTERNAL_ERROR", message: "boom" });
    response.headers.set("x-request-id", "req-header-2");
    mockFetch(response);

    await expect(apiRequest({ url: "/x" })).rejects.toThrow("status 500");

    expect(useNotificationStore().queue[0].message).toBe("boom Request ID: req-header-2");
  });

  test("leaves a client error without a request id even when the header has one", async () => {
    mockFetch(
      new Response(JSON.stringify({ statusCode: 400, message: "BoundaryId required." }), {
        status: 400,
        headers: { "x-request-id": "req-header-3" },
      }),
    );

    await expect(apiRequest({ url: "/x" })).rejects.toThrow("status 400");

    const [note] = useNotificationStore().queue;
    expect(note.message).toBe("BoundaryId required.");
    expect(note.persistent).toBe(false);
  });
});

describe("readErrorBody", () => {
  test("prefers the h3 statusMessage over the message", async () => {
    const body = { statusCode: 404, statusMessage: "Boundary not found.", message: "Not Found" };

    const result = await readErrorBody(new Response(JSON.stringify(body), { status: 404 }));

    expect(result).toEqual({ data: undefined, message: "Boundary not found." });
  });

  test("uses a short plain-text body as the message", async () => {
    const result = await readErrorBody(new Response(" No systems to export. ", { status: 400 }));

    expect(result.message).toBe("No systems to export.");
  });

  test("ignores HTML and long bodies", async () => {
    const html = await readErrorBody(new Response("<html>Bad Gateway</html>", { status: 502 }));
    const long = await readErrorBody(new Response("x".repeat(200), { status: 500 }));

    expect(html.message).toBeUndefined();
    expect(long.message).toBeUndefined();
  });

  test("ignores a data object that has no error code", async () => {
    const body = { statusCode: 400, message: "Bad input.", data: { field: "name" } };

    const result = await readErrorBody(new Response(JSON.stringify(body), { status: 400 }));

    expect(result).toEqual({ data: undefined, message: "Bad input." });
  });
});
