export type ControlStatus = "Compliant" | "Non_Compliant" | "Not_Applicable" | "Not_Reviewed";

export type ControlFindingCounts = {
  [key: string]: number;
  Compliant: number;
  Non_Compliant: number;
  Not_Applicable: number;
  Not_Reviewed: number;
};
