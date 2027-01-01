import type { ControlFindingCounts, ControlStatus } from "~/types/controlFindings";
import type { FindingCounts } from "~/types/findings";

export type ComparedBoundary = {
  id: number;
  name: string;
  StigLibraryId: number;
  stigLibrary: string;
};

export type ControlPosture = {
  ControlId: number;
  ControlEnhancementId: number | null;
  number: string;
  title: string;
  reference: ControlStatus | null;
  target: ControlStatus | null;
};

export type ControlFamilyPosture = {
  controlFamilyId: number;
  name: string;
  reference: ControlFindingCounts;
  target: ControlFindingCounts;
  controls: ControlPosture[];
};

export type ComparedStig = {
  id: number;
  stigid: string;
  title: string;
  version: string;
  release: number;
  date: string;
};

export type FindingStatus = "Open" | "NotAFinding" | "Not_Reviewed" | "Not_Applicable";

export type PairedStig = ComparedStig & { findings: FindingCounts };

export type StigPair = { reference: PairedStig; target: PairedStig };

export type StigCoverage = {
  onlyReference: ComparedStig[];
  onlyTarget: ComparedStig[];
  both: StigPair[];
};

export type BoundaryComparison = {
  reference: ComparedBoundary;
  target: ComparedBoundary;
  PolicyDocument: { id: number; title: string; version: string };
  controlPosture: ControlFamilyPosture[];
  stigCoverage: StigCoverage;
};

export type BoundaryWithRole = {
  id: number;
  name: string;
  companyName: string | null;
  myRoleId: number;
};
