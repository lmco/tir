import { createError } from "h3";

const ADMIN_ROLE_ID = 1;
const ADMIN_ROLE_REQUIRED = { statusCode: 403, statusMessage: "Administrator role required." };

export function assertAdminRole(roleId: number | null | undefined): void {
  if (roleId !== ADMIN_ROLE_ID) throw createError(ADMIN_ROLE_REQUIRED);
}

export function isAdminRoleRefusal(error: unknown): boolean {
  const { statusCode, statusMessage } = (error ?? {}) as Record<string, unknown>;
  return (
    statusCode === ADMIN_ROLE_REQUIRED.statusCode &&
    statusMessage === ADMIN_ROLE_REQUIRED.statusMessage
  );
}
