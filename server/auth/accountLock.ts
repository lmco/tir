import { createError, getCookie, type H3Event } from "h3";
import type { Transaction } from "sequelize";
import { Session, User } from "../../db/models";
import { SESSION_COOKIE_NAME } from "./sessionService";

export async function lockAccount(userId: number, transaction: Transaction): Promise<void> {
  await User.findByPk(userId, { attributes: ["id"], transaction, lock: transaction.LOCK.UPDATE });
}

export async function lockAccountAsSignedIn(
  signedIn: { userId: number; sessionId: string | null | undefined },
  accountId: number,
  transaction: Transaction,
): Promise<boolean> {
  const accountIds = [...new Set([signedIn.userId, accountId])].sort((a, b) => a - b);
  for (const id of accountIds) await lockAccount(id, transaction);
  if (!signedIn.sessionId) return false;
  const session = await Session.findOne({
    where: { id: signedIn.sessionId, UserId: signedIn.userId },
    attributes: ["id"],
    transaction,
  });
  return session !== null;
}

export function lockSignedInAccount(
  userId: number,
  sessionId: string | null | undefined,
  transaction: Transaction,
): Promise<boolean> {
  return lockAccountAsSignedIn({ userId, sessionId }, userId, transaction);
}

export async function lockAccountForCaller(
  event: H3Event,
  caller: { id: number },
  accountId: number,
  transaction: Transaction,
): Promise<void> {
  const signedIn = { userId: caller.id, sessionId: getCookie(event, SESSION_COOKIE_NAME) };
  if (!(await lockAccountAsSignedIn(signedIn, accountId, transaction))) {
    throw createError({ statusCode: 401, statusMessage: "Sign in again." });
  }
}
