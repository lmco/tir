import inflection from "inflection";
import type {
  AdditiveCounts,
  CompanyRollup,
  RollupCoverage,
  UniqueCounts,
} from "~/types/boundarySummary";
import { severityTileItems, vulnTileItems, type CountTileItem } from "~/utils/countTiles";

type RowCounts = { counts: AdditiveCounts; coverage?: RollupCoverage };

export type ExplorerRow = {
  id: number;
  type: "Company" | "Boundary";
  myRoleId?: number | null;
};

export type CompanyRollupView = {
  coverage: RollupCoverage;
  totals: AdditiveCounts;
  unique: UniqueCounts;
  rows: Record<string, RowCounts>;
};

export type RollupState =
  | { kind: "hidden" }
  | { kind: "loading" }
  | { kind: "loaded"; rollup: CompanyRollupView }
  | { kind: "noRole" }
  | { kind: "failed"; error: unknown };

export type RowRollup =
  | { kind: "none" }
  | { kind: "loading" }
  | ({ kind: "counts" } & RowCounts)
  | { kind: "marker"; text: string };

export const ROLLUP_FAILED = "The totals could not be loaded";

const FORBIDDEN = 403;
const NOT_INCLUDED: RowRollup = { kind: "marker", text: "No role, not included in totals" };

const rowKey = ({ type, id }: Pick<ExplorerRow, "type" | "id">) => `${type}:${id}`;

export function readCompanyRollup(response: CompanyRollup): CompanyRollupView {
  const rows: CompanyRollupView["rows"] = {};
  for (const boundary of response.boundaries) {
    rows[rowKey({ type: "Boundary", id: boundary.id })] = { counts: boundary };
  }
  for (const { id, sumOfBoundaries, coverage } of response.childCompanies) {
    rows[rowKey({ type: "Company", id })] = { counts: sumOfBoundaries, coverage };
  }
  return {
    coverage: response.coverage,
    totals: response.sumOfBoundaries,
    unique: response.uniqueAcrossBoundaries,
    rows,
  };
}

export async function fetchRollupState(
  request: () => Promise<CompanyRollup>,
): Promise<RollupState> {
  try {
    return { kind: "loaded", rollup: readCompanyRollup(await request()) };
  } catch (error) {
    const { statusCode } = error as { statusCode?: number };
    return statusCode === FORBIDDEN ? { kind: "noRole" } : { kind: "failed", error };
  }
}

function holdsRole(row: ExplorerRow, state: RollupState) {
  return state.kind === "loaded" ? rowKey(row) in state.rollup.rows : Boolean(row.myRoleId);
}

export function rowRollup(row: ExplorerRow, state: RollupState): RowRollup {
  if (state.kind === "hidden") return { kind: "none" };
  if (state.kind === "noRole") {
    return row.myRoleId ? { kind: "none" } : { kind: "marker", text: "No role" };
  }
  if (!holdsRole(row, state)) return NOT_INCLUDED;
  if (state.kind === "loading") return { kind: "loading" };
  if (state.kind === "failed") return { kind: "none" };
  return { kind: "counts", ...state.rollup.rows[rowKey(row)]! };
}

export type RowCountGroup = {
  label: string;
  total?: number;
  parts: (CountTileItem & { count: number })[];
};

export function rowCountGroups(counts: AdditiveCounts, systemsLabel: string): RowCountGroup[] {
  const partsOf = (items: CountTileItem[], from: Record<string, number>) =>
    items.map((item) => ({ ...item, count: from[item.name]! }));
  return [
    { label: systemsLabel, total: counts.systemCount, parts: [] },
    {
      label: "Open",
      total: counts.totalCounts.Open,
      parts: partsOf(severityTileItems, counts.totalSeverityCounts),
    },
    { label: "Vulns", parts: partsOf(vulnTileItems, counts.vulnTotalCounts) },
  ];
}

export function spokenCounts({ total, parts }: RowCountGroup) {
  const named = parts.map(({ text, count }) => `${text} ${count}`);
  return [...(total === undefined ? [] : [total]), ...named].join(", ");
}

/** Companies without a role stay open to an Admin, who manages them, and at the top level. */
export function mayOpenRow(
  row: ExplorerRow,
  state: RollupState,
  viewer: { isAdmin: boolean; atTopLevel: boolean },
) {
  if (holdsRole(row, state)) return true;
  return row.type === "Company" && (viewer.isAdmin || viewer.atTopLevel);
}

export function coveredBoundaries(
  { boundariesCovered, boundariesTotal }: RollupCoverage,
  boundaryTerm: string,
) {
  const plural = inflection.pluralize(boundaryTerm).toLowerCase();
  if (boundariesTotal === 0) return `No ${plural}`;
  const noun = boundariesTotal === 1 ? boundaryTerm.toLowerCase() : plural;
  return `${boundariesCovered} of ${boundariesTotal} ${noun}`;
}

export function coverageText(
  coverage: RollupCoverage,
  terms: { boundary: string; company: string },
) {
  const covered = coveredBoundaries(coverage, terms.boundary);
  if (coverage.boundariesTotal === 0) return `${covered} to total`;
  if (coverage.companiesTotal === 1) return `Totals cover ${covered}`;
  const companies = inflection.pluralize(terms.company).toLowerCase();
  return `Totals cover ${covered} in ${coverage.companiesTotal} ${companies}`;
}
