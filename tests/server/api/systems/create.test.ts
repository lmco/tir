import { createError, defineEventHandler, type H3Event } from "h3";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SystemRoles } from "~/types/system";

const create = vi.hoisted(() => vi.fn());
vi.mock("~/db/models", () => ({ System: { create } }));

const userCheck = vi.fn();
const event = { context: { requestId: "req-92" } } as H3Event;
const system = { name: "test", BoundaryId: 7, hostName: "host" };

beforeEach(() => {
  create.mockReset().mockImplementation((body) => body);
  vi.stubGlobal("defineEventHandler", defineEventHandler);
  vi.stubGlobal("createError", createError);
  vi.stubGlobal("userCheck", userCheck.mockReset().mockResolvedValue({ BoundaryRoleId: 2 }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function submit(fields: { role?: unknown }) {
  vi.stubGlobal("readBody", () => Promise.resolve({ ...system, ...fields }));
  const { default: handler } = await import("~/server/api/systems/create.post");
  return handler(event);
}

test.each(Object.values(SystemRoles))("preserves %s and other system fields", async (role) => {
  await expect(submit({ role })).resolves.toMatchObject({ ...system, role });
  expect(userCheck).toHaveBeenCalledWith(event, undefined, system.BoundaryId, undefined);
});

test.each([{}, { role: "" }])("uses the default role for %j", async (fields) => {
  await submit(fields);
  expect([undefined, SystemRoles.None]).toContain(create.mock.calls[0][0].role);
});

test.each([null, "InvalidRole", "   ", 123, {}, false, ["None"]].map((role) => ({ role })))(
  "rejects $role before writing",
  async ({ role }) => {
    await expect(submit({ role })).rejects.toMatchObject({
      statusCode: 400,
      data: {
        code: "VALIDATION_ERROR",
        requestId: "req-92",
        issues: [
          {
            path: "body.role",
            message: expect.stringContaining(Object.values(SystemRoles).join(", ")),
          },
        ],
      },
    });
    expect(create).not.toHaveBeenCalled();
  },
);

test.each([4, undefined])("checks boundary role %s before validation", async (BoundaryRoleId) => {
  userCheck.mockResolvedValue({ BoundaryRoleId });
  await expect(submit({ role: null })).rejects.toMatchObject({ statusCode: 401 });
  expect(create).not.toHaveBeenCalled();
});
