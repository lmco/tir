import type { H3Event } from "h3";
import { Boundary, Tier } from "../../db/models";
import { effectiveBoundaryRoles, effectiveCompanyRoles } from "../auth/effectiveRole";
import type {
  AdditiveCounts,
  BoundaryCounts,
  CompanyRollup,
  RollupCoverage,
  UniqueCounts,
} from "../../types/boundarySummary";
import { createApiError } from "./apiValidation";
import { emptyBoundaryCounts, emptyUniqueCounts, getBoundaryCounts } from "./boundaryCounts";

const ADDITIVE_GROUPS = [
  "totalCounts",
  "totalSeverityCounts",
  "vulnTotalCounts",
  "auditCounts",
  "assessorCounts",
] as const;

function refusal(event: H3Event) {
  return createApiError({
    statusCode: 403,
    code: "FORBIDDEN",
    message: "A role on this company is required.",
    requestId: event.context.requestId,
  });
}

function emptyTotals(): AdditiveCounts {
  const {
    systemCount,
    totalCounts,
    totalSeverityCounts,
    vulnTotalCounts,
    auditCounts,
    assessorCounts,
  } = emptyBoundaryCounts();
  return {
    systemCount,
    totalCounts,
    totalSeverityCounts,
    vulnTotalCounts,
    auditCounts,
    assessorCounts,
  };
}

function addInto(totals: AdditiveCounts, counts: BoundaryCounts) {
  totals.systemCount += counts.systemCount;
  for (const group of ADDITIVE_GROUPS) {
    const target = totals[group] as Record<string, number>;
    for (const [key, value] of Object.entries(counts[group]))
      target[key] = (target[key] ?? 0) + value;
  }
}

type Company = { id: number; name: string; parentId: number | null };
type NamedBoundary = { id: number; name: string; TierId: number };

const BY_NAME: [string, string][] = [
  ["name", "ASC"],
  ["id", "ASC"],
];

async function loadCompanies() {
  return (await Tier.findAll({
    attributes: ["id", "name", "parentId"],
    order: BY_NAME,
    raw: true,
  })) as unknown as Company[];
}

function branchesBelow(companies: Company[], rootId: number) {
  const childrenOf = new Map<number, number[]>();
  for (const { id, parentId } of companies) {
    if (parentId === null) continue;
    if (!childrenOf.has(parentId)) childrenOf.set(parentId, []);
    childrenOf.get(parentId)!.push(id);
  }
  const branchOf = new Map<number, number | null>([[rootId, null]]);
  const parentOf = new Map<number, number>();
  const queue = [rootId];
  for (let next = 0; next < queue.length; next++) {
    const parent = queue[next]!;
    for (const child of childrenOf.get(parent) ?? []) {
      if (branchOf.has(child)) continue;
      branchOf.set(child, parent === rootId ? child : branchOf.get(parent)!);
      parentOf.set(child, parent);
      queue.push(child);
    }
  }
  return { branchOf, parentOf };
}

function companiesOpenedFrom(
  rootId: number,
  branchOf: Map<number, number | null>,
  parentOf: Map<number, number>,
  companyRoles: Map<number, unknown>,
) {
  const opened = new Set<number>();
  for (const id of branchOf.keys()) {
    const parent = parentOf.get(id);
    const parentOpened = id === rootId || (parent !== undefined && opened.has(parent));
    if (parentOpened && companyRoles.has(id)) opened.add(id);
  }
  return opened;
}

function subtotal(
  rows: BoundaryCounts[],
  coverage: RollupCoverage,
  uniqueAcrossBoundaries: UniqueCounts,
) {
  const sumOfBoundaries = emptyTotals();
  for (const counts of rows) addInto(sumOfBoundaries, counts);
  return { coverage, sumOfBoundaries, uniqueAcrossBoundaries };
}

export async function getCompanyRollup(event: H3Event, tierId: number): Promise<CompanyRollup> {
  const { user } = await userCheck(event);
  const companies = await loadCompanies();
  const company = companies.find(({ id }) => id === tierId);
  if (!company) throw refusal(event);

  const { branchOf, parentOf } = branchesBelow(companies, tierId);
  const companyRoles = await effectiveCompanyRoles(user.id, [...branchOf.keys()]);
  if (!companyRoles.has(tierId)) throw refusal(event);
  const opened = companiesOpenedFrom(tierId, branchOf, parentOf, companyRoles);

  const boundaries = (await Boundary.findAll({
    where: { TierId: [...branchOf.keys()] },
    attributes: ["id", "name", "TierId"],
    order: BY_NAME,
    raw: true,
  })) as unknown as NamedBoundary[];
  const roles = await effectiveBoundaryRoles(
    user.id,
    boundaries.filter(({ TierId }) => opened.has(TierId)).map(({ id }) => id),
  );
  const counted = (boundary: NamedBoundary) =>
    opened.has(boundary.TierId) && roles.has(boundary.id);
  const reachable = boundaries.filter(counted);
  const groupOf = new Map<number, number>();
  for (const { id, TierId } of reachable) {
    const branch = branchOf.get(TierId);
    if (branch) groupOf.set(id, branch);
  }
  const { byBoundary, uniqueAcrossBoundaries, uniqueByGroup } = await getBoundaryCounts(
    reachable.map((boundary) => boundary.id),
    groupOf,
  );
  const countsOf = (id: number) => byBoundary.get(id) ?? emptyBoundaryCounts();

  const own = boundaries.filter((boundary) => boundary.TierId === tierId);
  const childCompanies: CompanyRollup["childCompanies"] = [];
  const childCompaniesWithoutRole: CompanyRollup["childCompaniesWithoutRole"] = [];
  for (const child of companies.filter(({ id }) => branchOf.get(id) === id)) {
    if (!opened.has(child.id)) {
      childCompaniesWithoutRole.push({ id: child.id, name: child.name });
      continue;
    }
    const inBranch = boundaries.filter((boundary) => branchOf.get(boundary.TierId) === child.id);
    const reached = inBranch.filter(counted);
    const coverage = {
      boundariesCovered: reached.length,
      boundariesTotal: inBranch.length,
      companiesTotal: [...branchOf.values()].filter((branch) => branch === child.id).length,
    };
    childCompanies.push({
      id: child.id,
      name: child.name,
      ...subtotal(
        reached.map(({ id }) => countsOf(id)),
        coverage,
        uniqueByGroup.get(child.id) ?? emptyUniqueCounts(),
      ),
    });
  }

  const coverage = {
    boundariesCovered: reachable.length,
    boundariesTotal: boundaries.length,
    companiesTotal: branchOf.size,
  };
  return {
    company: { id: company.id, name: company.name },
    ...subtotal(
      reachable.map(({ id }) => countsOf(id)),
      coverage,
      uniqueAcrossBoundaries,
    ),
    boundaries: own.filter(counted).map(({ id, name }) => ({ id, name, ...countsOf(id) })),
    boundariesWithoutRole: own
      .filter((boundary) => !counted(boundary))
      .map(({ id, name }) => ({ id, name })),
    childCompanies,
    childCompaniesWithoutRole,
  };
}
