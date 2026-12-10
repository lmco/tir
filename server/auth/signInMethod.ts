import { SIGN_IN_METHODS, type SignInMethod } from "~/types/auth";

const ADMIN_ROLE_ID = 1;

export function isSignInMethod(value: unknown): value is SignInMethod {
  return SIGN_IN_METHODS.includes(value as SignInMethod);
}

export function accountMethod(user: { creationMethod?: string | null }): SignInMethod {
  return isSignInMethod(user.creationMethod) ? user.creationMethod : "local";
}

/** Why the actor may not change an account's sign-in method, or null when they may. */
export function methodChangeRefusal(actor: { UserRoleId: number }): string | null {
  return actor.UserRoleId === ADMIN_ROLE_ID ? null : "Administrator role required.";
}

export type MethodAvailability = Record<SignInMethod, boolean>;

type LockoutSubject = {
  UserRoleId?: number | null;
  creationMethod?: string | null;
  password?: string | null;
};

function canSignIn(user: LockoutSubject, available: MethodAvailability): boolean {
  if (available.local && user.password) return true;
  const method = accountMethod(user);
  return method !== "local" && available[method];
}

/** Whether at least one Admin has a way in. It judges by method, since any provider of an account's method lets it in. */
export function anyAdminCanSignIn(users: LockoutSubject[], available: MethodAvailability): boolean {
  return users.some((u) => u.UserRoleId === ADMIN_ROLE_ID && canSignIn(u, available));
}

export { LOCKOUT_REFUSAL } from "./identityGuard";
