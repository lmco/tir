import { createError } from "h3";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const caller = vi.hoisted(() => ({ BoundaryRoleId: 1 as number | undefined }));
const summary = vi.hoisted(() => ({ rows: [] as unknown[], calls: [] as unknown[][] }));
vi.hoisted(() => {
  Object.assign(globalThis, {
    defineEventHandler: (handler: unknown) => handler,
    userCheck: () => Promise.resolve(caller),
    getQuery: (event: { query: Record<string, unknown> }) => event.query,
  });
});

vi.mock("~/server/utils/controls", () => ({
  getControlSummary: (...args: unknown[]) => {
    summary.calls.push(args);
    return Promise.resolve(summary.rows);
  },
}));

let getSummary: (event: unknown) => Promise<unknown>;

beforeAll(async () => {
  Object.assign(globalThis, { createError });
  getSummary = (await import("../../../server/api/control/getSummary.get")).default as any;
});

beforeEach(() => {
  caller.BoundaryRoleId = 1;
  summary.rows = [];
  summary.calls = [];
});

describe("GET /api/control/getSummary", () => {
  test("returns the items of a control record", async () => {
    summary.rows = [{ ControlRecordItemId: 7, number: "AC-1" }];

    const result = await getSummary({ query: { BoundaryId: "3", controlRecordId: "12" } });

    expect(result).toEqual(summary.rows);
    expect(summary.calls).toEqual([[3, 12]]);
  });

  test("answers 404 when the control record has no items in the boundary", async () => {
    await expect(
      getSummary({ query: { BoundaryId: "3", controlRecordId: "999999" } }),
    ).rejects.toMatchObject({
      statusCode: 404,
      statusMessage: "Control record not found in this boundary.",
    });
  });

  test("answers 404 for a control record id that cannot be a record id and does not read the summary", async () => {
    for (const controlRecordId of ["abc", "12abc", "1.5", "0", "-4", "2147483648", "1e12"]) {
      await expect(
        getSummary({ query: { BoundaryId: "3", controlRecordId } }),
      ).rejects.toMatchObject({
        statusCode: 404,
        statusMessage: "Control record not found in this boundary.",
      });
    }
    expect(summary.calls).toEqual([]);
  });

  test("answers 403 without a role on the boundary and does not read the summary", async () => {
    caller.BoundaryRoleId = undefined;

    await expect(
      getSummary({ query: { BoundaryId: "3", controlRecordId: "12" } }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(summary.calls).toEqual([]);
  });
});
