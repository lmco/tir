/* eslint-disable no-use-before-define */
import {
  Model,
  DataTypes,
  type InferAttributes,
  type InferCreationAttributes,
  type CreationOptional,
} from "sequelize";

export class AuditLog extends Model<InferAttributes<AuditLog>, InferCreationAttributes<AuditLog>> {
  declare id: CreationOptional<number>;
  declare time: string;
  declare action: string;
  declare outcome: string;
  declare actorUserId: number | null;
  declare actorLabel: string | null;
  declare actorAuthMethod: string | null;
  declare actorIdentityId: number | null;
  declare targetType: string | null;
  declare targetId: string | null;
  declare targetLabel: string | null;
  declare targetUserId: number | null;
  declare relatedUserId: number | null;
  declare sourceIp: string | null;
  declare sessionRef: string | null;
  declare userAgent: string | null;
  declare method: string | null;
  declare route: string | null;
  declare instance: string | null;
  declare detail: Record<string, unknown> | null;
}

// Sequelize writes the column name into a definition, so each attribute needs an object of its own.
const text = () => ({ type: DataTypes.TEXT, allowNull: true });
const integer = () => ({ type: DataTypes.INTEGER, allowNull: true });

AuditLog.init(
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      // Without this Sequelize sends id as NULL on insert, which Postgres rejects.
      autoIncrement: true,
    },
    time: { type: DataTypes.TEXT, allowNull: false },
    action: { type: DataTypes.TEXT, allowNull: false },
    outcome: { type: DataTypes.TEXT, allowNull: false },
    actorUserId: integer(),
    actorLabel: text(),
    actorAuthMethod: text(),
    actorIdentityId: integer(),
    targetType: text(),
    targetId: text(),
    targetLabel: text(),
    targetUserId: integer(),
    relatedUserId: integer(),
    sourceIp: text(),
    sessionRef: text(),
    userAgent: text(),
    method: text(),
    route: text(),
    instance: text(),
    detail: { type: DataTypes.JSON, allowNull: true },
  },
  {
    sequelize,
    modelName: "AuditLog",
    timestamps: false,
    noIsoTimestamps: true,
  },
);

function refuseWrite(): never {
  throw new Error("The audit record is append-only. An entry cannot be changed or deleted.");
}

AuditLog.addHook("beforeUpdate", refuseWrite);
AuditLog.addHook("beforeDestroy", refuseWrite);
AuditLog.addHook("beforeBulkUpdate", refuseWrite);
AuditLog.addHook("beforeBulkDestroy", refuseWrite);
AuditLog.addHook("beforeUpsert", refuseWrite);
