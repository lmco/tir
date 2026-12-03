import type { H3Event } from "h3";
import { Boundary, Tier } from "../../db/models";
import { userCheck } from "./permissionCheck";
import type { BoundaryResultSeverity, BoundaryResultStatus } from "~/types/boundaryResults";

const severityRank: Record<string, number> = { high: 3, medium: 2, low: 1 };
const severityLabel: Record<string, BoundaryResultSeverity> = {
  high: "CAT I",
  medium: "CAT II",
  low: "CAT III",
};

// The one place stored statuses become response strings, so an alternate style can be added here.
const statusLabel: Record<string, BoundaryResultStatus> = {
  Open: "Open",
  NotAFinding: "NotAFinding",
  Not_Applicable: "Not_Applicable",
  Not_Reviewed: "Not_Reviewed",
};

export const resultSeverity = (severity: string): BoundaryResultSeverity =>
  severityLabel[severity] ?? "";

export const resultStatus = (status: string): BoundaryResultStatus => statusLabel[status];

export const isSeverityDowngraded = (effective: string, catalog: string): boolean =>
  (severityRank[effective] ?? 0) < (severityRank[catalog] ?? 0);

export const compareVulnNum = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { numeric: true });

function readWholeNumber(value: unknown, name: string, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const text = String(value);
  if (!/^\d+$/.test(text)) {
    throw createError({ statusCode: 400, statusMessage: `${name} must be a whole number.` });
  }
  return parseInt(text, 10);
}

export function readResultsPaging(event: H3Event, defaultLimit: number, maxLimit: number) {
  const query = getQuery(event);
  const requestedLimit = readWholeNumber(query.limit, "limit", defaultLimit);
  if (requestedLimit < 1) {
    throw createError({ statusCode: 400, statusMessage: "limit must be at least 1." });
  }
  return {
    limit: Math.min(requestedLimit, maxLimit),
    offset: readWholeNumber(query.offset, "offset", 0),
  };
}

/** Resolves the :id boundary for a member of it, and throws 400, 401 or 404 otherwise. */
export async function requireResultsBoundary(event: H3Event) {
  const rawId = getRouterParam(event, "id") ?? "";
  if (!/^\d+$/.test(rawId)) {
    throw createError({ statusCode: 400, statusMessage: "Valid boundary id required." });
  }
  const boundaryId = parseInt(rawId, 10);

  const checkResult = await userCheck(event, undefined, boundaryId, undefined);
  if (!checkResult.BoundaryRoleId) {
    throw createError({
      statusCode: 401,
      statusMessage: "Permission Not Granted. Not a member of this boundary.",
    });
  }

  const boundary = await Boundary.findByPk(boundaryId, {
    attributes: ["id", "name", "PolicyDocumentId"],
    include: [{ model: Tier, attributes: ["id", "name"] }],
  });
  if (!boundary) {
    throw createError({ statusCode: 404, statusMessage: `Boundary not found: ${boundaryId}` });
  }

  return {
    boundary,
    header: {
      companyID: boundary.Tier?.id ?? null,
      companyName: boundary.Tier?.name ?? "",
      boundaryID: boundary.id,
      boundaryName: boundary.name,
    },
  };
}
