export type MemberRoleId = number;

export interface InheritedRole {
  TierId: number;
  TierRoleId: MemberRoleId;
}

export interface EffectiveBoundaryRole {
  BoundaryRoleId: MemberRoleId;
  ownRoleId: MemberRoleId | null;
  inheritedFrom: InheritedRole | null;
}

export interface EffectiveBoundaryMember extends EffectiveBoundaryRole {
  UserId: number;
}

export interface EffectiveCompanyRole {
  TierRoleId: MemberRoleId;
  ownRoleId: MemberRoleId | null;
  inheritedFrom: InheritedRole | null;
}

export interface EffectiveCompanyMember extends EffectiveCompanyRole {
  UserId: number;
}
