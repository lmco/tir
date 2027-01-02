import { Sequelize } from "sequelize";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ProgressStreamer } from "~/server/utils/progressBar";

const item = (id: string, index: string) => `<cci_item id="${id}">
  <status>draft</status><publishdate>2009-05-13</publishdate>
  <contributor>DISA FSO</contributor><definition>Test</definition><type>policy</type>
  <references><reference creator="NIST" title="NIST SP 800-53" version="5" location="https://example.test" index="${index}" /></references>
</cci_item>`;

const cciList = (publishdate: string, ids = ["CCI-000001", "CCI-000002"]) => `<cci_list>
  <metadata><version>${publishdate}</version><publishdate>${publishdate}</publishdate></metadata>
  <cci_items>${ids.map((id, index) => item(id, `AC-1 ${index}`)).join("")}</cci_items>
</cci_list>`;

const streamer = { status: vi.fn(), progress: vi.fn() } as unknown as ProgressStreamer;

let db: Sequelize;
let models: typeof import("~/db/models");
let importCciList: typeof import("~/server/utils/cci").importCciList;
let alreadyImported: string;

beforeEach(async () => {
  vi.resetModules();
  db = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
  db.addHook("beforeValidate", (row) => {
    row.dataValues.creationDate ??= new Date().toISOString();
    row.dataValues.lastUpdate ??= new Date().toISOString();
  });
  vi.stubGlobal("sequelize", db);
  vi.stubGlobal("logger", { error: vi.fn(), info: vi.fn() });
  models = await import("~/db/models");
  ({ importCciList, CCI_LIST_ALREADY_IMPORTED: alreadyImported } = await import(
    "~/server/utils/cci"
  ));
  const { CciList, PolicyDocument, CciItem, CciReference, CciItem_CciReference: links } = models;
  for (const model of [CciList, PolicyDocument, CciItem, CciReference, links]) await model.sync();
});

afterEach(async () => {
  await db.close();
  vi.unstubAllGlobals();
});

async function unfinishedList(publishdate: string) {
  const list = await models.CciList.create({
    version: publishdate,
    publishdate,
    importComplete: false,
  });
  await models.CciItem.create({
    cciId: "CCI-000001",
    status: "draft",
    publishdate: "2009-05-13",
    contributor: "DISA FSO",
    definition: "Test",
    typePolicy: true,
    typeTechnical: false,
    CciListId: list.id,
  });
  return list;
}

test("the next import finishes a list that an earlier import left unfinished", async () => {
  const list = await unfinishedList("2026-12-14");

  expect(await importCciList(cciList("2026-12-14"), streamer)).toMatchObject({ success: true });

  expect(await models.CciList.count()).toBe(1);
  expect((await list.reload()).importComplete).toBe(true);
  expect(await models.CciItem.count({ where: { CciListId: list.id } })).toBe(2);
});

test("a retry finishes an import that failed after the SQLite mid-import commit", async () => {
  const { CciList, CciItem, CciReference, CciItem_CciReference: links } = models;
  const xml = cciList("2026-12-14", ["CCI-002500", "CCI-002501"]);
  const upsert = CciItem.upsert.bind(CciItem);
  const failing = vi.spyOn(CciItem, "upsert").mockImplementation((values, options) => {
    if (values.cciId === "CCI-002501") return Promise.reject(new Error("write failed"));
    return upsert(values, options);
  });

  expect(await importCciList(xml, streamer)).toMatchObject({ success: false });
  expect(await CciItem.count()).toBe(1);
  expect((await CciList.findOne())?.importComplete).toBe(false);

  failing.mockRestore();
  expect(await importCciList(xml, streamer)).toMatchObject({ success: true });
  expect(await CciList.count()).toBe(1);
  expect((await CciList.findOne())?.importComplete).toBe(true);
  expect(await CciItem.count()).toBe(2);
  expect(await CciReference.count()).toBe(2);
  expect(await links.count()).toBe(2);
});

test("a list with a single item stores that item before it is marked complete", async () => {
  expect(await importCciList(cciList("2026-12-14", ["CCI-000001"]), streamer)).toMatchObject({
    success: true,
  });

  expect(await models.CciItem.count()).toBe(1);
  expect(await models.CciReference.count()).toBe(1);
  expect((await models.CciList.findOne())?.importComplete).toBe(true);
});

test("a finished list is not imported a second time", async () => {
  await importCciList(cciList("2026-12-14"), streamer);

  expect(await importCciList(cciList("2026-12-14"), streamer)).toEqual({
    success: false,
    error: alreadyImported,
  });
});

test("an unfinished newer list is not replaced by an older one", async () => {
  await unfinishedList("2026-12-14");

  expect(await importCciList(cciList("2025-01-23"), streamer)).toMatchObject({ success: false });
  expect((await models.CciList.findOne())?.publishdate).toBe("2026-12-14");
});

test("a second import is refused while one is running", async () => {
  const first = importCciList(cciList("2026-12-14"), streamer);

  expect(await importCciList(cciList("2026-12-14"), streamer)).toMatchObject({
    success: false,
    error: expect.stringContaining("already running"),
  });
  expect(await first).toMatchObject({ success: true });
});
