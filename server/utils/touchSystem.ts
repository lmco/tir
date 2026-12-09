import { DateTime } from "luxon";
import type { Transaction } from "sequelize";
import { System } from "../../db/models";

export async function touchSystem(systemId: number, transaction?: Transaction): Promise<void> {
  await System.update(
    { lastUpdate: DateTime.now().toISO() },
    { where: { id: systemId }, transaction },
  );
}
