import type { H3Event } from "h3";
import { Boundary, Tier } from "../../db/models";
import { effectiveBoundaryRoles } from "../auth/effectiveRole";
import type { AdditiveCounts, BoundaryCounts, CompanyRollup } from "../../types/boundarySummary";
import { createApiError } from "./apiValidation";
import { emptyBoundaryCounts, getBoundaryCounts } from "./boundaryCounts";

const ADMIN_ROLE_ID = 1;
const ADDITIVE_GROUPS = [
  "totalCounts",
  "totalSeverityCounts",
  "vulnTotalCounts",
  "auditCounts",
  "assessorCounts",
] as const;

export async function requireRoleOnCompanyOrAdmin(event: H3Event, tierId: number) {
  const { user, UserRoleId, TierRoleId } = await userCheck(
    event,
    undefined,
    undefined,
    String(tierId),
  );
  if (TierRoleId || UserRoleId === ADMIN_ROLE_ID) return user.id as number;
  throw createApiError({
    statusCode: 403,
    code: "FORBIDDEN",
    message: `A role on company ${tierId} is required.`,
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

export async function getCompanyRollup(
  event: H3Event,
  userId: number,
  tierId: number,
): Promise<CompanyRollup> {
  const company = await Tier.findByPk(tierId, { attributes: ["id", "name"] });
  if (!company) {
    throw createApiError({
      statusCode: 404,
      code: "NOT_FOUND",
      message: `Company ${tierId} not found.`,
      requestId: event.context.requestId,
    });
  }

  const boundaries = await Boundary.findAll({
    where: { TierId: tierId },
    attributes: ["id", "name"],
    order: [
      ["name", "ASC"],
      ["id", "ASC"],
    ],
  });
  const roles = await effectiveBoundaryRoles(
    userId,
    boundaries.map((boundary) => boundary.id),
  );
  const withRole = boundaries.filter((boundary) => roles.has(boundary.id));
  const { byBoundary, uniqueAcrossBoundaries } = await getBoundaryCounts(
    withRole.map((boundary) => boundary.id),
  );

  const totals = emptyTotals();
  const rows: CompanyRollup["boundaries"] = [];
  for (const { id, name } of withRole) {
    const counts = byBoundary.get(id) ?? emptyBoundaryCounts();
    addInto(totals, counts);
    rows.push({ id, name, ...counts });
  }

  return {
    company: { id: company.id, name: company.name },
    coverage: { boundariesCovered: withRole.length, boundariesTotal: boundaries.length },
    sumOfBoundaries: totals,
    uniqueAcrossBoundaries,
    boundaries: rows,
    boundariesWithoutRole: boundaries
      .filter((boundary) => !roles.has(boundary.id))
      .map(({ id, name }) => ({ id, name })),
  };
}
