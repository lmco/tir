import { createHash } from "node:crypto";
import { Op, type Transaction } from "sequelize";
import { ConnectIntent } from "../../db/models";
import { pendingConnectExpiry } from "./connectDecision";

export interface StartedConnect {
  UserId: number;
  sessionHash: string;
  providerKey: string;
  expiresAt: string;
}

export const secretHash = (value: string) => createHash("sha256").update(value).digest("hex");

export async function recordConnectIntent(
  started: { state: string; userId: number; sessionId: string; providerKey: string },
  transaction: Transaction,
  now = new Date(),
): Promise<void> {
  await ConnectIntent.destroy({
    where: { expiresAt: { [Op.lte]: now.toISOString() } },
    transaction,
  });
  await ConnectIntent.create(
    {
      id: secretHash(started.state),
      UserId: started.userId,
      sessionHash: secretHash(started.sessionId),
      providerKey: started.providerKey,
      expiresAt: pendingConnectExpiry(now),
    },
    { transaction },
  );
}

export async function takeConnectIntent(
  state: string,
  transaction: Transaction,
): Promise<StartedConnect | null> {
  const intent = await ConnectIntent.findByPk(secretHash(state), { transaction });
  if (!intent) return null;
  const taken = await ConnectIntent.destroy({ where: { id: intent.id }, transaction });
  if (taken !== 1) return null;
  return {
    UserId: intent.UserId,
    sessionHash: intent.sessionHash,
    providerKey: intent.providerKey,
    expiresAt: intent.expiresAt,
  };
}
