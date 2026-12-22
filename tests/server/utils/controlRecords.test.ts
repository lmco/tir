import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { NOT_REVIEWED, openSummaryDb, type SummaryDb } from "../helpers/summaryDb";

let db: SummaryDb;
let createControlRecordsForPolicyDocument: (
  BoundaryId: number,
  policyDocumentId: unknown,
) => Promise<void>;
let repair: { run: () => Promise<number> };
let boundaries = 0;

const addBoundary = (fields: Record<string, unknown> = {}) =>
  db.addBoundary(`Boundary ${++boundaries}`, fields);

const records = (BoundaryId: number) =>
  db.ControlRecord.findAll({
    where: { BoundaryId },
    include: [db.ControlFamily, db.ControlRecordItem],
    order: [["ControlFamilyId", "ASC"]],
  });

beforeAll(async () => {
  db = await openSummaryDb();
  ({ createControlRecordsForPolicyDocument } = await import("../../../server/utils/controls"));
  ({ missingControlRecords: repair } = await import(
    "../../../server/utils/dbRepair/missingControlRecords"
  ));

  const rev5 = await db.addRevision("rev5");
  await db.addControl(rev5.id, "Access Control", "AC-1", 2);
  await db.addControl(rev5.id, "Access Control", "AC-2");
  await db.addControl(rev5.id, "Audit and Accountability", "AU-2");
}, 60000);

beforeEach(async () => {
  await db.ControlRecord.destroy({ where: {} });
});

afterAll(() => db?.close());

describe("createControlRecordsForPolicyDocument", () => {
  test("gives the boundary one record per control family, every item Not Reviewed", async () => {
    const boundary = await addBoundary();

    await createControlRecordsForPolicyDocument(boundary.id, db.rev5Document.id);

    const created = await records(boundary.id);
    expect(created.map((record) => record.ControlFamily?.name)).toEqual([
      "Access Control",
      "Audit and Accountability",
    ]);
    expect(created.map((record) => record.ControlRecordItems?.length)).toEqual([4, 1]);
    for (const item of created.flatMap((record) => record.ControlRecordItems ?? [])) {
      expect(item).toMatchObject({
        ComplianceStatusId: NOT_REVIEWED,
        AuditControlStatusId: NOT_REVIEWED,
        AssessorControlStatusId: NOT_REVIEWED,
      });
    }
  });

  test("adds nothing when the boundary already has its records", async () => {
    const boundary = await addBoundary();
    await createControlRecordsForPolicyDocument(boundary.id, db.rev5Document.id);
    const items = await db.controlRecordItemCount();

    await createControlRecordsForPolicyDocument(boundary.id, String(db.rev5Document.id));

    expect(await db.controlRecordCount(boundary.id)).toBe(2);
    expect(await db.controlRecordItemCount()).toBe(items);
  });

  test("overlapping calls leave one record per control family", async () => {
    const boundary = await addBoundary();

    await Promise.all(
      [1, 2, 3, 4].map(() =>
        createControlRecordsForPolicyDocument(boundary.id, db.rev5Document.id),
      ),
    );

    const created = await records(boundary.id);
    expect(created.map((record) => record.ControlFamily?.name)).toEqual([
      "Access Control",
      "Audit and Accountability",
    ]);
    expect(created.map((record) => record.ControlRecordItems?.length)).toEqual([4, 1]);
  });

  test.each([
    ["a policy document without a control revision", () => db.documentWithoutControls.id],
    ["an unknown policy document", () => 9999],
    ["a missing policy document", () => undefined],
  ])("creates nothing for %s", async (_name, policyDocumentId) => {
    const boundary = await addBoundary();

    await createControlRecordsForPolicyDocument(boundary.id, policyDocumentId());

    expect(await db.controlRecordCount(boundary.id)).toBe(0);
  });
});

describe("while a control revision is still importing", () => {
  beforeEach(async () => {
    await db.Boundary.destroy({ where: {} });
    await db.ControlRevision.update({ importComplete: false }, { where: { name: "rev5" } });
  });

  afterEach(async () => {
    await db.ControlRevision.update({ importComplete: true }, { where: { name: "rev5" } });
  });

  test("a new boundary gets no partial records and the repair fills them in later", async () => {
    const boundary = await addBoundary();

    await createControlRecordsForPolicyDocument(boundary.id, db.rev5Document.id);
    expect(await db.controlRecordCount(boundary.id)).toBe(0);
    expect(await repair.run()).toBe(0);

    await db.ControlRevision.update({ importComplete: true }, { where: { name: "rev5" } });
    expect(await repair.run()).toBe(1);
    expect(await db.controlRecordCount(boundary.id)).toBe(2);
  });
});

describe("missingControlRecords repair", () => {
  beforeEach(async () => {
    await db.Boundary.destroy({ where: {} });
  });

  test("creates records for every boundary that has none and reports how many", async () => {
    const first = await addBoundary();
    const second = await addBoundary();
    const alreadyHasRecords = await addBoundary();
    await createControlRecordsForPolicyDocument(alreadyHasRecords.id, db.rev5Document.id);
    const itemsBefore = await db.controlRecordItemCount();

    expect(await repair.run()).toBe(2);

    expect(await db.controlRecordCount(first.id)).toBe(2);
    expect(await db.controlRecordCount(second.id)).toBe(2);
    expect(await db.controlRecordCount(alreadyHasRecords.id)).toBe(2);
    expect(await db.controlRecordItemCount()).toBe(itemsBefore * 3);
    expect(await repair.run()).toBe(0);
  });

  test("carries on to the next boundary when one fails", async () => {
    const failing = await addBoundary();
    const next = await addBoundary();
    const bulkCreate = vi
      .spyOn(db.ControlRecord, "bulkCreate")
      .mockRejectedValueOnce(new Error("connection lost"));

    try {
      expect(await repair.run()).toBe(1);
    } finally {
      bulkCreate.mockRestore();
    }

    expect(await db.controlRecordCount(failing.id)).toBe(0);
    expect(await db.controlRecordCount(next.id)).toBe(2);
    expect(await repair.run()).toBe(1);
    expect(await db.controlRecordCount(failing.id)).toBe(2);
  });

  test("skips a boundary whose policy document has no control revision", async () => {
    const boundary = await addBoundary({ PolicyDocumentId: db.documentWithoutControls.id });

    expect(await repair.run()).toBe(0);
    expect(await db.controlRecordCount(boundary.id)).toBe(0);
  });
});
