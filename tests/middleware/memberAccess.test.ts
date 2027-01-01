import { afterEach, beforeEach, expect, test, vi } from "vitest";

const request = vi.fn();
const navigateTo = vi.fn();

beforeEach(() => {
  vi.stubGlobal("defineNuxtRouteMiddleware", (middleware: unknown) => middleware);
  vi.stubGlobal("useRequestFetch", () => request);
  vi.stubGlobal("navigateTo", navigateTo);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function openBoundary(boundaryId: string) {
  const { default: middleware } = await import("../../middleware/memberAccess");
  const to = { params: { boundaryId } } as any;
  return middleware(to, to);
}

test("lets a member open the boundary", async () => {
  request.mockResolvedValue({ status: "success" });

  expect(await openBoundary("1")).toBeUndefined();
  expect(request).toHaveBeenCalledWith("/api/boundaries/summary", {
    query: { BoundaryId: "1", authOnly: true },
  });
});

test("sends a refused user to the home page", async () => {
  request.mockRejectedValue(new Error("401"));

  await openBoundary("1");

  expect(navigateTo).toHaveBeenCalledWith("/home");
});

test("asks again on a repeat visit, so a removed member is refused", async () => {
  request.mockResolvedValueOnce({ status: "success" }).mockRejectedValueOnce(new Error("401"));

  await openBoundary("1");
  expect(navigateTo).not.toHaveBeenCalled();

  await openBoundary("1");
  expect(navigateTo).toHaveBeenCalledWith("/home");
});
