import { createError } from "h3";

const OWNER_ROLE_ID = 1;
const ADMIN_ROLE_ID = 1;
const OWNER_ROLE_REFUSED = {
  statusCode: 403,
  statusMessage: "Only the Owner or an Admin can give the Owner role.",
};

interface Requester {
  UserRoleId?: number | null;
  memberRoleId: number | null;
}

export function assertMayGiveRole({ UserRoleId, memberRoleId }: Requester, roleId: unknown) {
  if (Number(roleId) !== OWNER_ROLE_ID) return;
  if (memberRoleId === OWNER_ROLE_ID || UserRoleId === ADMIN_ROLE_ID) return;
  throw createError(OWNER_ROLE_REFUSED);
}
