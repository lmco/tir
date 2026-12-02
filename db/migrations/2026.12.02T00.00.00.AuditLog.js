import { DataTypes } from "sequelize";

const TABLE = "AuditLogs";

// Plain columns with no defaults and no foreign keys: a later migration can insert an entry with
// raw SQL (a UTC ISO 8601 `time`, JSON text in `detail`), and an entry outlives the accounts it names.
export const up = async ({ context: sequelize }) => {
  const queryInterface = sequelize.getQueryInterface();
  const transaction = await sequelize.transaction();
  try {
    await queryInterface.createTable(
      TABLE,
      {
        id: { type: DataTypes.INTEGER, allowNull: false, primaryKey: true, autoIncrement: true },
        time: { type: DataTypes.TEXT, allowNull: false },
        action: { type: DataTypes.TEXT, allowNull: false },
        outcome: { type: DataTypes.TEXT, allowNull: false },
        actorUserId: { type: DataTypes.INTEGER, allowNull: true },
        actorLabel: { type: DataTypes.TEXT, allowNull: true },
        actorAuthMethod: { type: DataTypes.TEXT, allowNull: true },
        actorIdentityId: { type: DataTypes.INTEGER, allowNull: true },
        targetType: { type: DataTypes.TEXT, allowNull: true },
        targetId: { type: DataTypes.TEXT, allowNull: true },
        targetLabel: { type: DataTypes.TEXT, allowNull: true },
        targetUserId: { type: DataTypes.INTEGER, allowNull: true },
        relatedUserId: { type: DataTypes.INTEGER, allowNull: true },
        sourceIp: { type: DataTypes.TEXT, allowNull: true },
        sessionRef: { type: DataTypes.TEXT, allowNull: true },
        userAgent: { type: DataTypes.TEXT, allowNull: true },
        method: { type: DataTypes.TEXT, allowNull: true },
        route: { type: DataTypes.TEXT, allowNull: true },
        instance: { type: DataTypes.TEXT, allowNull: true },
        detail: { type: DataTypes.JSON, allowNull: true },
      },
      { transaction },
    );
    const indexes = [
      ["targetUserId", "time"],
      ["relatedUserId", "time"],
      ["actorUserId", "time"],
      ["time"],
    ];
    for (const fields of indexes) {
      const name = `${TABLE}_${fields.join("_")}`;
      await queryInterface.addIndex(TABLE, fields, { name, transaction });
    }
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
};

export const down = async ({ context: sequelize }) => {
  await sequelize.getQueryInterface().dropTable(TABLE);
};
