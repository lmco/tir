const OWNER_ROLE_ID = 1;
const CO_OWNER_ROLE_ID = 2;

export interface MemberRow {
  UserId: number;
  ownRoleId?: number | null;
  readOnly?: boolean;
  inheritedFrom?: { TierId: number; TierRoleId: number; companyName?: string } | null;
  [roleIdKey: string]: unknown;
}

export function storedRoleId(row: MemberRow, roleIdKey: string) {
  return row.ownRoleId === undefined ? (row[roleIdKey] as number) : row.ownRoleId;
}

export function roleComesFromCompany(row: MemberRow, roleIdKey: string) {
  return Boolean(row.inheritedFrom) && row[roleIdKey] !== row.ownRoleId;
}

export function holdsOwnMembership(rows: MemberRow[], userId: number) {
  return rows.some((row) => row.UserId === userId && !row.readOnly);
}

export function managesMembers(rows: MemberRow[], userId: number, roleIdKey: string) {
  const roleId = rows.find((row) => row.UserId === userId)?.[roleIdKey];
  return roleId === OWNER_ROLE_ID || roleId === CO_OWNER_ROLE_ID;
}

export function ownsByOwnMembership(rows: MemberRow[], userId: number, roleIdKey: string) {
  const row = rows.find((candidate) => candidate.UserId === userId);
  return Boolean(row) && storedRoleId(row!, roleIdKey) === OWNER_ROLE_ID;
}
