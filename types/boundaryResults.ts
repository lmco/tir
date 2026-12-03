export type BoundaryResultSeverity = "CAT I" | "CAT II" | "CAT III" | "";

export type BoundaryResultStatus = "Open" | "NotAFinding" | "Not_Applicable" | "Not_Reviewed";

type BoundaryResultsHeader = {
  companyID: number | null;
  companyName: string;
  boundaryID: number;
  boundaryName: string;
};

export type BoundaryResultRule = {
  title: string;
  vulnID: string;
  ruleID: string;
  stigID: string;
  status: BoundaryResultStatus;
  severity: BoundaryResultSeverity;
  isDowngraded: boolean;
  controls: string[];
  ccis: string[];
};

export type BoundaryResults = BoundaryResultsHeader & {
  uniqueOpen: number;
  uniqueClose: number;
  uniqueNA: number;
  uniqueNotReviewed: number;
  totalRules: number;
  totalOpen: number;
  totalClose: number;
  totalNA: number;
  totalNotReviewed: number;
  totalChecks: number;
  limit: number;
  offset: number;
  results: BoundaryResultRule[];
};

export type BoundaryHostFinding = {
  vulnID: string;
  ruleID: string;
  stigID: string;
  status: BoundaryResultStatus;
  severity: BoundaryResultSeverity;
  isDowngraded: boolean;
};

export type BoundaryHostStig = {
  title: string;
  findings: BoundaryHostFinding[];
};

export type BoundaryHost = {
  systemID: number;
  host: string;
  fqdn: string;
  ip: string[];
  mac: string[];
  stigs: BoundaryHostStig[];
};

export type BoundaryHostSummary = BoundaryResultsHeader & {
  totalHosts: number;
  limit: number;
  offset: number;
  results: BoundaryHost[];
};
