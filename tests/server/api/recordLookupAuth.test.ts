import { afterEach, beforeEach, expect, test, vi } from "vitest";

const { findByPk, findOne } = vi.hoisted(() => ({
  findByPk: vi.fn(),
  findOne: vi.fn(),
}));

vi.mock("~/db/models", () => ({
  Boundary_User: {},
  BoundaryRole: {},
  ControlRecord: {},
  ControlRecordItem: { findByPk },
  System: {},
}));
vi.mock("~/db/models/boundary", () => ({ Boundary: {} }));
vi.mock("~/db/models/nessusOverride", () => ({ NessusOverride: { findOne } }));

beforeEach(() => {
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("readBody", (event: { body: unknown }) => event.body);
  vi.stubGlobal("createError", (error: unknown) => error);
  vi.stubGlobal("userCheck", vi.fn().mockRejectedValue({ statusCode: 401 }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test.each([true, false])(
  "updateItem rejects a missing session before lookup (exists=%s)",
  async (exists) => {
    const { default: handler } = await import(
      "~/server/api/control/controlRecordItems/updateItem.put"
    );
    findByPk.mockResolvedValue(exists ? { ControlRecord: { BoundaryId: 2 } } : null);

    await expect(handler({ body: { ControlRecordItemId: 7 } } as never)).rejects.toMatchObject({
      statusCode: 401,
    });
    expect(findByPk).not.toHaveBeenCalled();
  },
);

test.each([true, false])(
  "removeLock rejects a missing session before lookup (exists=%s)",
  async (exists) => {
    const { default: handler } = await import("~/server/api/vuln/removeLock.delete");
    findOne.mockResolvedValue(exists ? { SystemId: 2 } : null);

    await expect(handler({ body: { id: 7 } } as never)).rejects.toMatchObject({ statusCode: 401 });
    expect(findOne).not.toHaveBeenCalled();
  },
);
