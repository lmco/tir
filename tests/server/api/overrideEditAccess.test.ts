import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { openSummaryDb, type SummaryDb } from "../helpers/summaryDb";

const stamps = {
  creationDate: "2026-12-01T00:00:00.000Z",
  lastUpdate: "2026-12-01T00:00:00.000Z",
};

let db: SummaryDb;
let systemA: number;
let systemB: number;
let overrideA: number;
let overrideB: number;

beforeAll(async () => {
  db = await openSummaryDb();
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("readBody", (event: { body: unknown }) => Promise.resolve(event.body));
  vi.stubGlobal("userCheck", () =>
    Promise.resolve({
      user: { id: 2 },
      UserRoleId: 2,
      BoundaryRoleId: 3,
    }),
  );

  const boundary = await db.addBoundary("Override Boundary");
  systemA = (await db.addSystem(boundary.id, "System A")).id;
  systemB = (await db.addSystem(boundary.id, "System B")).id;
  const stig = await db.addStig("Override STIG");
  const rule = await db.addRule(stig, "medium");
  overrideA = (
    await db.Override.create({
      status: "Open",
      SystemId: systemA,
      StigDatumId: rule.id,
      ...stamps,
    } as never)
  ).id;
  overrideB = (
    await db.Override.create({
      status: "Open",
      SystemId: systemB,
      StigDatumId: rule.id,
      ...stamps,
    } as never)
  ).id;
});

afterAll(() => db?.close());

test("refuses to edit an override that belongs to another system", async () => {
  const { default: handler } = await import("~/server/api/override/edit.put");

  await expect(
    handler({ body: { id: overrideB, SystemId: systemA, name: "NotAFinding" } } as never),
  ).rejects.toMatchObject({ statusCode: 403 });

  const untouched = await db.Override.findByPk(overrideB);
  expect(untouched?.status).toBe("Open");
  expect(untouched?.lastUpdate).toBe(stamps.lastUpdate);
});

test("edits an override in the checked system and bumps lastUpdate", async () => {
  const { default: handler } = await import("~/server/api/override/edit.put");

  await handler({ body: { id: overrideA, SystemId: systemA, name: "NotAFinding" } } as never);

  const edited = await db.Override.findByPk(overrideA);
  expect(edited?.status).toBe("NotAFinding");
  expect(edited?.lastUpdate).not.toBe(stamps.lastUpdate);
});
