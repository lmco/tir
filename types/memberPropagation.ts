import type { MemberRoleId } from "./effectiveRole";

export type PropagationOutcome = "set" | "alreadyHeld";

export interface PropagationTarget {
  type: "Tier" | "Boundary";
  id: number;
  name: string;
  outcome: PropagationOutcome;
  roleBefore: MemberRoleId | null;
  roleWritten: MemberRoleId | null;
}

export interface PropagationGroup {
  TierId: number;
  name: string;
  parentId: number | null;
  depth: number;
  company: PropagationTarget | null;
  boundaries: PropagationTarget[];
}

export interface MemberPropagation {
  TierId: number;
  companyName: string;
  UserId: number;
  TierRoleId: MemberRoleId;
  roleToWrite: MemberRoleId;
  planId: string;
  counts: Record<PropagationOutcome, number>;
  groups: PropagationGroup[];
}
