import { literal, Op, type Transaction } from "sequelize";
import { AuditLog } from "~/db/models";

export const TRAIL_LIMIT = 200;

export interface TrailEntry {
  id: number;
  time: string;
  action: string;
  outcome: string;
  actorLabel: string | null;
  targetType: string | null;
  targetId: string | null;
}

export interface AccountTrail {
  aboutTheAccount: { entries: TrailEntry[]; total: number; omitted: number };
  byTheAccountElsewhere: { total: number; byAction: Record<string, number> };
}

export async function accountTrailSince(
  userId: number,
  since: string,
  transaction: Transaction,
): Promise<AccountTrail> {
  const inTheTrail = { [Op.gte]: new Date(Date.parse(since)).toISOString() };
  const aboutTheAccount = { targetUserId: userId, time: inTheTrail };
  const entries = await AuditLog.findAll({
    where: aboutTheAccount,
    attributes: [
      "id",
      "time",
      "action",
      "outcome",
      "actorLabel",
      "targetType",
      "targetId",
      [literal("COUNT(*) OVER ()"), "total"],
    ],
    order: [["id", "ASC"]],
    limit: TRAIL_LIMIT,
    transaction,
  });
  const total = entries.length ? Number(entries[0].get("total")) : 0;

  const elsewhere = await AuditLog.count({
    where: {
      actorUserId: userId,
      time: inTheTrail,
      [Op.or]: [{ targetUserId: null }, { targetUserId: { [Op.ne]: userId } }],
    },
    attributes: ["action"],
    group: ["action"],
    transaction,
  });
  const byAction: Record<string, number> = {};
  for (const { action, count } of elsewhere) byAction[String(action)] = count;

  return {
    aboutTheAccount: {
      entries: entries.map((entry) => ({
        id: entry.id,
        time: entry.time,
        action: entry.action,
        outcome: entry.outcome,
        actorLabel: entry.actorLabel,
        targetType: entry.targetType,
        targetId: entry.targetId,
      })),
      total,
      omitted: total - entries.length,
    },
    byTheAccountElsewhere: {
      total: elsewhere.reduce((sum, { count }) => sum + count, 0),
      byAction,
    },
  };
}
