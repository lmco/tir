import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { openSummaryDb, type SummaryDb } from "../helpers/summaryDb";

let db: SummaryDb;
let compare: (event: unknown) => Promise<any>;
let roles: Map<number, number>;
let ids: Record<string, number>;
const userCheck = vi.fn((_event: unknown, _systemId: unknown, boundaryId: number) =>
  Promise.resolve({ BoundaryRoleId: roles.get(Number(boundaryId)) ?? null }),
);

const OWNER = 1;
const ASSESSOR = 3;

beforeAll(async () => {
  db = await openSummaryDb();
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("userCheck", userCheck);
  compare = (
    await import("../../../server/api/boundaries/[boundaryId]/compare/[targetBoundaryId].get")
  ).default as never;
  const { createControlRecords } = await import("../../../server/utils/controls");

  const rev5 = await db.addRevision("rev5");
  await db.addControl(rev5.id, "Access Control", "AC-1");
  const os = await db.addStig("Operating System");

  const reference = await db.addBoundary("Reference");
  const target = await db.addBoundary("Target");
  await db.applyStig(await db.addSystem(reference.id, "web1"), os);
  await db.applyStig(await db.addSystem(target.id, "web2"), os);
  await createControlRecords(reference.id, "5");
  await createControlRecords(target.id, "5");

  const rev4Document = await db.PolicyDocument.create({
    title: "NIST SP 800-53 Revision 4",
    version: "4",
    creationDate: "2026-12-01T00:00:00.000Z",
    lastUpdate: "2026-12-01T00:00:00.000Z",
  });
  const onRev4 = await db.addBoundary("On revision 4", { PolicyDocumentId: rev4Document.id });

  ids = { reference: reference.id, target: target.id, onRev4: onRev4.id, os: os.id };
}, 60000);

beforeEach(() => {
  roles = new Map();
  userCheck.mockClear();
});

afterAll(() => db?.close());

const compareOf = (boundaryId: unknown, targetBoundaryId: unknown) =>
  compare({
    path: `/api/boundaries/${boundaryId}/compare/${targetBoundaryId}`,
    context: {
      requestId: "request-1",
      params: { boundaryId: String(boundaryId), targetBoundaryId: String(targetBoundaryId) },
    },
  });

describe("GET /api/boundaries/:boundaryId/compare/:targetBoundaryId", () => {
  test("compares the two boundaries for a caller with a role on both", async () => {
    roles.set(ids.reference, OWNER).set(ids.target, ASSESSOR);

    const comparison = await compareOf(ids.reference, ids.target);

    expect(comparison.reference.id).toBe(ids.reference);
    expect(comparison.target.id).toBe(ids.target);
    expect(comparison.controlPosture[0].controls).toEqual([
      expect.objectContaining({
        number: "AC-1",
        reference: "Not_Reviewed",
        target: "Not_Reviewed",
      }),
    ]);
    expect(comparison.stigCoverage.both).toEqual([
      expect.objectContaining({ reference: expect.objectContaining({ id: ids.os }) }),
    ]);
    expect(userCheck.mock.calls.map((call) => call[2])).toEqual([ids.reference, ids.target]);
  });

  test.each([
    ["the reference", "target"],
    ["the target", "reference"],
  ])("refuses a caller with a role on %s only", async (_label, missing) => {
    const other = missing === "target" ? "reference" : "target";
    roles.set(ids[other], OWNER);

    await expect(compareOf(ids.reference, ids.target)).rejects.toMatchObject({
      statusCode: 403,
      data: { code: "FORBIDDEN", message: `A role on boundary ${ids[missing]} is required.` },
    });
  });

  test("refuses a boundary that does not exist the same way as one without a role", async () => {
    roles.set(ids.reference, OWNER);

    await expect(compareOf(ids.reference, 9999)).rejects.toMatchObject({
      statusCode: 403,
      data: { message: "A role on boundary 9999 is required." },
    });
  });

  test("answers 422 naming both policy documents when they differ", async () => {
    roles.set(ids.reference, OWNER).set(ids.onRev4, OWNER);

    await expect(compareOf(ids.reference, ids.onRev4)).rejects.toMatchObject({
      statusCode: 422,
      statusMessage: expect.stringMatching(/NIST SP 800-53 Revision 5.*NIST SP 800-53 Revision 4/),
    });
  });

  test.each([
    ["abc", "1"],
    ["1", "0"],
    ["1", "-2"],
  ])("rejects the ids %s and %s before checking roles", async (boundaryId, targetBoundaryId) => {
    await expect(compareOf(boundaryId, targetBoundaryId)).rejects.toMatchObject({
      statusCode: 400,
      data: { code: "VALIDATION_ERROR" },
    });
    expect(userCheck).not.toHaveBeenCalled();
  });

  test("refuses the same boundary on both sides before checking roles", async () => {
    roles.set(ids.reference, OWNER);

    await expect(compareOf(ids.reference, ids.reference)).rejects.toMatchObject({
      statusCode: 400,
      data: {
        code: "VALIDATION_ERROR",
        issues: [
          {
            path: "params.targetBoundaryId",
            message: "The reference and the target must be different boundaries.",
          },
        ],
      },
    });
    expect(userCheck).not.toHaveBeenCalled();
  });
});
