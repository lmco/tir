import { Op, type Transaction } from "sequelize";
import { atOrAfter } from "../auth/resetDecision";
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
  const instant = Date.parse(since);
  const inTheTrail = { [Op.gte]: new Date(instant).toISOString() };
  const about = await AuditLog.findAll({
    where: { targetUserId: userId, time: inTheTrail },
    attributes: ["id", "time", "action", "outcome", "actorLabel", "targetType", "targetId"],
    order: [["id", "ASC"]],
    transaction,
  });
  const sinceBind = about.filter((entry) => atOrAfter(instant, entry.time));

  const elsewhere = await AuditLog.findAll({
    where: {
      actorUserId: userId,
      time: inTheTrail,
      [Op.or]: [{ targetUserId: null }, { targetUserId: { [Op.ne]: userId } }],
    },
    attributes: ["time", "action"],
    transaction,
  });
  const byAction: Record<string, number> = {};
  let total = 0;
  for (const entry of elsewhere) {
    if (!atOrAfter(instant, entry.time)) continue;
    total++;
    byAction[entry.action] = (byAction[entry.action] ?? 0) + 1;
  }

  return {
    aboutTheAccount: {
      entries: sinceBind.slice(0, TRAIL_LIMIT).map((entry) => ({
        id: entry.id,
        time: entry.time,
        action: entry.action,
        outcome: entry.outcome,
        actorLabel: entry.actorLabel,
        targetType: entry.targetType,
        targetId: entry.targetId,
      })),
      total: sinceBind.length,
      omitted: Math.max(0, sinceBind.length - TRAIL_LIMIT),
    },
    byTheAccountElsewhere: { total, byAction },
  };
}
