import {
  Boundary,
  Control,
  ControlEnhancement,
  ControlFamily,
  ControlNumber,
  ControlRecord,
  ControlRecordItem,
  Stig,
  StigAlias,
  PolicyDocument,
  StigLibrary,
  System,
} from "../../db/models";
import type {
  BoundaryComparison,
  ComparedBoundary,
  ComparedStig,
  ControlFamilyPosture,
  ControlPosture,
  StigCoverage,
} from "../../types/boundaryCompare";
import type { ControlFindingCounts } from "../../types/controlFindings";
import {
  CONTROL_STATUS_BY_ID,
  findControlRevision,
  requireBoundaryWithLibrary,
  type SummaryBoundary,
} from "./boundarySummary";

type Side = "reference" | "target";

const byNumber = new Intl.Collator("en", { numeric: true });

export async function compareBoundaries(
  referenceId: number,
  targetId: number,
): Promise<BoundaryComparison> {
  const reference = await findBoundaryToCompare(referenceId);
  const target = await findBoundaryToCompare(targetId);
  assertSamePolicyDocument(reference, target);
  const revision = await findControlRevision(reference);

  const controlPosture = buildControlPosture({
    reference: await findControlItems(reference.id, revision.id),
    target: await findControlItems(target.id, revision.id),
  });
  const stigCoverage = await matchStigs(
    await findAppliedStigs(reference),
    await findAppliedStigs(target),
  );

  const { id, title, version } = reference.PolicyDocument!;
  return {
    reference: describeBoundary(reference),
    target: describeBoundary(target),
    PolicyDocument: { id, title, version },
    controlPosture,
    stigCoverage,
  };
}

async function findBoundaryToCompare(boundaryId: number) {
  const boundary = await Boundary.findByPk(boundaryId, {
    attributes: ["id", "name", "PolicyDocumentId"],
    include: [
      { model: StigLibrary, attributes: ["id", "filename"] },
      { model: PolicyDocument, attributes: ["id", "title", "version"] },
    ],
  });
  return requireBoundaryWithLibrary(boundary, String(boundaryId));
}

function assertSamePolicyDocument(reference: SummaryBoundary, target: SummaryBoundary) {
  if (reference.PolicyDocumentId === target.PolicyDocumentId) return;
  const documentOf = (boundary: SummaryBoundary) =>
    boundary.PolicyDocument?.title ?? "no policy document";
  throw createError({
    statusCode: 422,
    statusMessage:
      `Boundaries on different policy documents cannot be compared: ` +
      `${reference.name} uses ${documentOf(reference)}, ${target.name} uses ${documentOf(target)}.`,
  });
}

function describeBoundary(boundary: SummaryBoundary): ComparedBoundary {
  return {
    id: boundary.id,
    name: boundary.name,
    StigLibraryId: boundary.StigLibrary.id,
    stigLibrary: boundary.StigLibrary.filename,
  };
}

function findControlItems(boundaryId: number, revisionId: number) {
  return ControlRecordItem.findAll({
    attributes: ["id", "ControlId", "ControlEnhancementId", "ComplianceStatusId"],
    include: [
      {
        model: ControlRecord,
        attributes: ["id", "ControlFamilyId"],
        required: true,
        where: { BoundaryId: boundaryId, ControlRevisionId: revisionId },
        include: [{ model: ControlFamily, attributes: ["id", "name"] }],
      },
      {
        model: Control,
        attributes: ["id", "title"],
        include: [{ model: ControlNumber, attributes: ["id", "number"] }],
      },
      { model: ControlEnhancement, attributes: ["id", "enhancementIdentifier", "title"] },
    ],
  });
}

function initializeControlCounts(): ControlFindingCounts {
  return { Compliant: 0, Non_Compliant: 0, Not_Applicable: 0, Not_Reviewed: 0 };
}

type FamilyInProgress = Omit<ControlFamilyPosture, "controls"> & {
  byControl: Map<string, ControlPosture>;
};

function buildControlPosture(items: Record<Side, ControlRecordItem[]>): ControlFamilyPosture[] {
  const families = new Map<number, FamilyInProgress>();

  const familyOf = (item: ControlRecordItem) => {
    const record = item.ControlRecord!;
    const existing = families.get(record.ControlFamilyId);
    if (existing) return existing;
    const added: FamilyInProgress = {
      controlFamilyId: record.ControlFamilyId,
      name: record.ControlFamily?.name ?? "Unknown",
      reference: initializeControlCounts(),
      target: initializeControlCounts(),
      byControl: new Map<string, ControlPosture>(),
    };
    families.set(record.ControlFamilyId, added);
    return added;
  };

  const controlOf = (family: FamilyInProgress, item: ControlRecordItem) => {
    const key = `${item.ControlId}:${item.ControlEnhancementId ?? ""}`;
    const existing = family.byControl.get(key);
    if (existing) return existing;
    const enhancement = item.ControlEnhancement;
    const added: ControlPosture = {
      ControlId: item.ControlId,
      ControlEnhancementId: item.ControlEnhancementId ?? null,
      number: enhancement?.enhancementIdentifier ?? item.Control?.ControlNumber?.number ?? "",
      title: enhancement?.title ?? item.Control?.title ?? "",
      reference: null,
      target: null,
    };
    family.byControl.set(key, added);
    return added;
  };

  for (const side of ["reference", "target"] as const) {
    for (const item of items[side]) {
      const family = familyOf(item);
      const status = CONTROL_STATUS_BY_ID[item.ComplianceStatusId ?? 0] ?? null;
      controlOf(family, item)[side] = status;
      if (status) family[side][status]++;
    }
  }

  return [...families.values()]
    .map(({ byControl, ...family }) => ({
      ...family,
      controls: [...byControl.values()].sort((a, b) => byNumber.compare(a.number, b.number)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function findAppliedStigs(boundary: SummaryBoundary) {
  return Stig.findAll({
    attributes: ["id", "stigid", "title", "version", "stigRelease", "stigDate"],
    include: [
      {
        model: System,
        attributes: ["id"],
        required: true,
        where: { BoundaryId: boundary.id },
        through: { attributes: [] },
      },
      {
        model: StigLibrary,
        attributes: ["id"],
        required: true,
        where: { id: boundary.StigLibrary.id },
        through: { attributes: [] },
      },
    ],
  });
}

function describeStig(stig: Stig): ComparedStig {
  return {
    id: stig.id,
    stigid: stig.stigid,
    title: stig.title,
    version: stig.version,
    release: stig.stigRelease,
    date: stig.stigDate,
  };
}

async function findAliasIdentifiers(stigs: Stig[]) {
  const aliases = await StigAlias.findAll({
    attributes: ["alias", "identifier"],
    where: { alias: [...new Set(stigs.map((stig) => stig.stigid))] },
  });
  const identifiers = new Map<string, string[]>();
  for (const { alias, identifier } of aliases) {
    identifiers.set(alias, [...(identifiers.get(alias) ?? []), identifier]);
  }
  return identifiers;
}

async function matchStigs(referenceStigs: Stig[], targetStigs: Stig[]): Promise<StigCoverage> {
  const identifiers = await findAliasIdentifiers([...referenceStigs, ...targetStigs]);
  const isAliasOf = (a: Stig, b: Stig) => identifiers.get(a.stigid)?.includes(b.stigid) ?? false;
  const sameBenchmark = (a: Stig, b: Stig) => a.stigid === b.stigid;
  const throughAlias = (a: Stig, b: Stig) => isAliasOf(a, b) || isAliasOf(b, a);

  const unmatchedReference = new Map(referenceStigs.map((stig) => [stig.id, stig]));
  const unmatchedTarget = new Map(targetStigs.map((stig) => [stig.id, stig]));
  const both: StigCoverage["both"] = [];

  for (const matches of [sameBenchmark, throughAlias]) {
    const onlyMatch = (stig: Stig, others: Map<number, Stig>) => {
      const found = [...others.values()].filter((other) => matches(stig, other));
      return found.length === 1 ? found[0] : undefined;
    };
    const unambiguousPairs = [...unmatchedReference.values()].flatMap((referenceStig) => {
      const targetStig = onlyMatch(referenceStig, unmatchedTarget);
      if (!targetStig || onlyMatch(targetStig, unmatchedReference) !== referenceStig) return [];
      return [{ referenceStig, targetStig }];
    });
    for (const { referenceStig, targetStig } of unambiguousPairs) {
      both.push({ reference: describeStig(referenceStig), target: describeStig(targetStig) });
      unmatchedReference.delete(referenceStig.id);
      unmatchedTarget.delete(targetStig.id);
    }
  }

  const byTitle = (a: ComparedStig, b: ComparedStig) => a.title.localeCompare(b.title);
  return {
    onlyReference: [...unmatchedReference.values()].map(describeStig).sort(byTitle),
    onlyTarget: [...unmatchedTarget.values()].map(describeStig).sort(byTitle),
    both: both.sort((a, b) => byTitle(a.reference, b.reference)),
  };
}
