import { Boundary, ControlRecord, ControlRevision, PolicyDocument } from "../../../db/models";
import { createControlRecords } from "../controls";
import type { DbRepair } from ".";

async function importedRevisionIdsByName() {
  const revisions = await ControlRevision.findAll({
    attributes: ["id", "name"],
    where: { importComplete: true },
  });
  return new Map(revisions.map((revision) => [revision.name, revision.id]));
}

async function boundaryRevisionsWithRecords() {
  const records = await ControlRecord.findAll({
    attributes: ["BoundaryId", "ControlRevisionId"],
    group: ["BoundaryId", "ControlRevisionId"],
    raw: true,
  });
  return new Set(records.map((record) => `${record.BoundaryId}:${record.ControlRevisionId}`));
}

export const missingControlRecords: DbRepair = {
  name: "missingControlRecords",
  async run() {
    const boundaries = await Boundary.findAll({
      attributes: ["id"],
      include: [{ model: PolicyDocument, attributes: ["version"], required: true }],
    });
    const revisionIds = await importedRevisionIdsByName();
    const haveRecords = await boundaryRevisionsWithRecords();

    let repaired = 0;
    for (const boundary of boundaries) {
      const version = boundary.PolicyDocument!.version;
      const revisionId = revisionIds.get(`rev${version}`);
      if (!revisionId || haveRecords.has(`${boundary.id}:${revisionId}`)) continue;
      try {
        await createControlRecords(boundary.id, version);
        repaired++;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        logger.error({
          service: "dbRepair",
          message: `missingControlRecords: boundary ${boundary.id} skipped: ${detail}`,
        });
      }
    }
    return repaired;
  },
};
