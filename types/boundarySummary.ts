import type { VulnCounts } from "~/types/nessus";
import type { FindingCounts } from "~/types/findings";
import type { ControlFindingCounts } from "~/types/controlFindings";
import type { SeverityCounts } from "~/types/severity";

export type SystemEntry = {
  id: number;
  name: string;
  override: boolean;
  stigsApplied: number[];
  findings: FindingCounts;
  severities: SeverityCounts;
};

export type StigEntry = {
  id: number;
  title: string;
  version: string;
  date: string;
  lastUpdate: string;
  findings: FindingCounts;
  severities: SeverityCounts;
};

type PolicyDocument = {
  id: number;
  title: string;
  version: string;
  creationDate: string;
  lastUpdate: string;
}
export type CveEntry = {
  id: number;
  cveId: string;
};

export type NessusReportEntry = {
  id: number;
  pluginOutput: string;
  cvssTemporalScore?: number;
  cvss3TemporalScore?: number;
  severityOverride?: number;
  statusOverride?: string;
  NessusReport: {
    id: number;
    System: {
      id: number;
      name: string;
    };
  };
};

export type VulnEntry = {
  id: number;
  pluginId: number;
  pluginName: string;
  riskFactor: string;
  riskOverride: boolean;
  status: string;
  Cves: CveEntry[];
  NessusReportItems: NessusReportEntry[];
};

export type SctmEntry = {
  id: number;
  controlFamilyId: number;
  controlFamilyName: string | null;
  abbreviation: string;
  date: string;
  findings: ControlFindingCounts;
};

export type BoundarySumary = {
  boundaryInfo: {
    id: number;
    name: string;
    StigLibraryId: number;
    stigLibrary: string;
    PolicyDocumentId: number;
    PolicyDocument:  PolicyDocument | undefined;
    TierId: number;
    Tier: string | undefined;
  };
  boundaryView: StigEntry[];
  systemView: SystemEntry[];
  vulnView: VulnEntry[];
  sctmView: SctmEntry[];
  uniqueCounts: FindingCounts;
  totalCounts: FindingCounts;
  vulnUniqueCounts: VulnCounts;
  vulnTotalCounts: VulnCounts;
  auditCounts: ControlFindingCounts;
  assessorCounts: ControlFindingCounts;
  uniqueSeverityCounts: SeverityCounts;
  totalSeverityCounts: SeverityCounts;
};

export type UniqueCounts = Pick<
  BoundarySumary,
  "uniqueCounts" | "uniqueSeverityCounts" | "vulnUniqueCounts"
>;

export type BoundaryCounts = UniqueCounts &
  Pick<
    BoundarySumary,
    "totalCounts" | "totalSeverityCounts" | "vulnTotalCounts" | "auditCounts" | "assessorCounts"
  > & { systemCount: number };

export type AdditiveCounts = Pick<
  BoundaryCounts,
  | "systemCount"
  | "totalCounts"
  | "totalSeverityCounts"
  | "vulnTotalCounts"
  | "auditCounts"
  | "assessorCounts"
>;

type Named = { id: number; name: string };

export type RollupCoverage = {
  boundariesCovered: number;
  boundariesTotal: number;
  companiesTotal: number;
};

export type CompanySubtotal = Named & {
  coverage: RollupCoverage;
  sumOfBoundaries: AdditiveCounts;
  uniqueAcrossBoundaries: UniqueCounts;
};

export type CompanyRollup = {
  company: Named;
  coverage: RollupCoverage;
  sumOfBoundaries: AdditiveCounts;
  uniqueAcrossBoundaries: UniqueCounts;
  boundaries: (Named & BoundaryCounts)[];
  boundariesWithoutRole: Named[];
  childCompanies: CompanySubtotal[];
  childCompaniesWithoutRole: Named[];
};

export type BoundaryCountsRollup = {
  byBoundary: Map<number, BoundaryCounts>;
  uniqueAcrossBoundaries: UniqueCounts;
  uniqueByGroup: Map<number, UniqueCounts>;
};
