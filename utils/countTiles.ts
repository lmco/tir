export type CountTileItem = { name: string; text: string; color: string };

export const findingTileItems: CountTileItem[] = [
  { name: "NotAFinding", text: "Not a Finding", color: "green" },
  { name: "Open", text: "Open", color: "red" },
  { name: "Not_Applicable", text: "Not Applicable", color: "sky" },
  { name: "Not_Reviewed", text: "Not Reviewed", color: "amber" },
];

export const vulnTileItems: CountTileItem[] = [
  { name: "Critical", text: "Critical", color: "red" },
  { name: "High", text: "High", color: "orange" },
  { name: "Medium", text: "Medium", color: "amber" },
  { name: "Low", text: "Low", color: "sky" },
  { name: "None", text: "None", color: "grey" },
];

export const severityTileItems: CountTileItem[] = [
  { name: "catI", text: "CAT I", color: "red" },
  { name: "catII", text: "CAT II", color: "orange" },
  { name: "catIII", text: "CAT III", color: "yellow" },
];

export const controlTileItems: CountTileItem[] = [
  { name: "Compliant", text: "Compliant", color: "green" },
  { name: "Non_Compliant", text: "Non-Compliant", color: "red" },
  { name: "Not_Applicable", text: "Not Applicable", color: "sky" },
  { name: "Not_Reviewed", text: "Not Reviewed", color: "amber" },
];
