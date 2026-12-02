/* eslint-disable no-use-before-define */
import {
  Model,
  DataTypes,
  type InferAttributes,
  type InferCreationAttributes,
  type CreationOptional,
  type SaveOptions,
} from "sequelize";

function refuseWrite(): Promise<never> {
  return Promise.reject(
    new Error("The audit record is append-only. An entry cannot be changed or deleted."),
  );
}

// Append-only is enforced on the methods and not with hooks, because a caller can switch hooks
// off and increment never runs them. Truncate, decrement and an instance update all go through
// the methods below.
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

  static update(): Promise<never> {
    return refuseWrite();
  }

  static destroy(): Promise<never> {
    return refuseWrite();
  }

  static upsert(): Promise<never> {
    return refuseWrite();
  }

  static increment(): Promise<never> {
    return refuseWrite();
  }

  static bulkCreate(records: any, options?: any): Promise<any> {
    if (options?.updateOnDuplicate) return refuseWrite();
    return super.bulkCreate.call(this, records, options);
  }

  save(options?: SaveOptions<InferAttributes<AuditLog>>): Promise<this> {
    if (!this.isNewRecord) return refuseWrite();
    return super.save(options);
  }

  destroy(): Promise<never> {
    return refuseWrite();
  }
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
