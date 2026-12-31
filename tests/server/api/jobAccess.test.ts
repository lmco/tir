import { afterEach, beforeEach, expect, test, vi } from "vitest";

const { userCheck, findOne } = vi.hoisted(() => ({
  userCheck: vi.fn(),
  findOne: vi.fn(),
}));

vi.mock("~/db/models", () => ({
  ImportJob: { findOne },
}));

beforeEach(() => {
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("getRouterParam", () => "job-1");
  vi.stubGlobal("userCheck", userCheck);
  vi.stubGlobal("createError", (error: { statusMessage: string }) =>
    Object.assign(new Error(error.statusMessage), error),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test("returns job status to a signed-in user who did not start the job", async () => {
  userCheck.mockResolvedValue({ UserRoleId: 2, user: { id: 7 } });
  findOne.mockResolvedValue({
    uid: "job-1",
    createdBy: 3,
    status: "running",
    percent: 10,
    message: "",
    error: null,
    result: null,
    stigLibraryId: null,
  });
  const { default: handler } = await import("~/server/api/stigLibrary/jobs/[id]/index.get");

  await expect(handler({} as never)).resolves.toMatchObject({ jobId: "job-1", percent: 10 });
});

test("refuses job status without a session", async () => {
  userCheck.mockRejectedValue(Object.assign(new Error("Unauthorized"), { statusCode: 401 }));
  const { default: handler } = await import("~/server/api/stigLibrary/jobs/[id]/index.get");

  await expect(handler({} as never)).rejects.toMatchObject({ statusCode: 401 });
});

test("returns job status to the user who started the job", async () => {
  userCheck.mockResolvedValue({ UserRoleId: 2, user: { id: 3 } });
  findOne.mockResolvedValue({
    uid: "job-1",
    createdBy: 3,
    status: "running",
    percent: 10,
    message: "working",
    error: null,
    result: null,
    stigLibraryId: null,
  });
  const { default: handler } = await import("~/server/api/stigLibrary/jobs/[id]/index.get");

  await expect(handler({} as never)).resolves.toMatchObject({ jobId: "job-1", percent: 10 });
});
