import { ControlRevision, PolicyDocument } from "../../db/models";

/** A policy document is an RMF version only when it has a control revision. */
export async function listRmfVersions() {
  const [documents, revisions] = await Promise.all([
    PolicyDocument.findAll(),
    ControlRevision.findAll({ attributes: ["name"] }),
  ]);
  const revisionNames = new Set(revisions.map((revision) => revision.name));
  return documents.filter((document) => revisionNames.has(`rev${document.version}`));
}

export async function isRmfVersion(policyDocumentId: unknown) {
  const id = Number(policyDocumentId);
  if (!Number.isInteger(id)) return false;
  const versions = await listRmfVersions();
  return versions.some((version) => version.id === id);
}
