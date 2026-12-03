export type BoundaryResultSeverity = "CAT I" | "CAT II" | "CAT III" | "";

export type BoundaryResultStatus = "Open" | "NotAFinding" | "Not_Applicable" | "Not_Reviewed";

export type BoundaryResultHost = {
  host: string;
  fqdn: string;
  ip: string[];
  mac: string[];
  status: BoundaryResultStatus;
  severity: BoundaryResultSeverity;
  isDowngraded: boolean;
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
  hosts: BoundaryResultHost[];
};

export type BoundaryResults = {
  companyID: number | null;
  companyName: string;
  boundaryID: number;
  boundaryName: string;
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
