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

const ACCESS_LOST = [401, 403];

/** Resolves to null when the caller can no longer read the member list. */
export async function reloadMemberRows(
  load: () => Promise<Record<string, unknown> | null>,
  listKey: string,
): Promise<MemberRow[] | null> {
  try {
    const list = await load();
    return list ? (list[listKey] as MemberRow[]) : null;
  } catch (error) {
    if (ACCESS_LOST.includes((error as { statusCode?: number })?.statusCode ?? 0)) return null;
    throw error;
  }
}

export type MemberReload =
  | { kind: "rows"; rows: MemberRow[] }
  | { kind: "lost" }
  | { kind: "superseded" };

export function latestMemberReload() {
  let latest = 0;
  return async (
    load: () => Promise<Record<string, unknown> | null>,
    listKey: string,
  ): Promise<MemberReload> => {
    const request = ++latest;
    try {
      const rows = await reloadMemberRows(load, listKey);
      if (request !== latest) return { kind: "superseded" };
      return rows === null ? { kind: "lost" } : { kind: "rows", rows };
    } catch (error) {
      if (request !== latest) return { kind: "superseded" };
      throw error;
    }
  };
}
