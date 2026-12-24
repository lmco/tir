import { expect, test, vi } from "vitest";
import { Sequelize } from "sequelize";
import type { ProgressStreamer } from "../../../server/utils/progressBar";

test("a single CCI item and its reference are persisted before completion", async () => {
  const db = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
  vi.stubGlobal("sequelize", db);
  vi.stubGlobal("logger", console);
  db.addHook("beforeValidate", (row) => {
    row.dataValues.creationDate ??= new Date().toISOString();
    row.dataValues.lastUpdate ??= new Date().toISOString();
  });
  try {
    const { CciList, CciItem, CciReference, PolicyDocument, CciItem_CciReference: cciItemReferences } = await import(
      "../../../db/models"
    );
    const { importCciList } = await import("../../../server/utils/cci");
    for (const model of [CciList, PolicyDocument, CciItem, CciReference, cciItemReferences]) {
      await model.sync();
    }
    const xml = `<cci_list>
      <metadata><version>2026-01-15</version><publishdate>2026-01-15</publishdate></metadata>
      <cci_items><cci_item id="CCI-000001">
        <status>draft</status><publishdate>2009-05-13</publishdate>
        <contributor>DISA FSO</contributor><definition>Test</definition><type>policy</type>
        <references><reference creator="NIST" title="NIST SP 800-53" version="3" location="https://csrc.nist.gov" index="AC-1 a" /></references>
      </cci_item></cci_items></cci_list>`;
    const stream = { status: vi.fn(), progress: vi.fn() } as unknown as ProgressStreamer;
    expect(await importCciList(xml, stream)).toMatchObject({ success: true });
    const list = await CciList.findOne();
    expect(list?.importComplete).toBe(true);
    expect(await CciItem.count({ where: { CciListId: list?.id } })).toBe(1);
    expect(await cciItemReferences.count()).toBe(1);
    expect(stream.progress).toHaveBeenLastCalledWith(100);
  } finally {
    await db.close();
    vi.unstubAllGlobals();
  }
});
