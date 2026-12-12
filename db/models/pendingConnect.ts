/* eslint-disable no-use-before-define */
import {
  Model,
  DataTypes,
  type InferAttributes,
  type InferCreationAttributes,
  type CreationOptional,
} from "sequelize";
import { utcNow } from "./identity";

export type PendingConnectPurpose = "signIn" | "profile";

export class PendingConnect extends Model<
  InferAttributes<PendingConnect>,
  InferCreationAttributes<PendingConnect>
> {
  declare id: string;
  declare UserId: number;
  declare purpose: CreationOptional<PendingConnectPurpose>;
  declare sessionHash: CreationOptional<string | null>;
  declare kind: string;
  declare providerUid: string;
  declare externalKey: string;
  declare email: string;
  declare emailVerified: CreationOptional<boolean | null>;
  declare claimName: CreationOptional<string | null>;
  declare claimGroups: CreationOptional<string[]>;
  declare grantedRoleId: CreationOptional<number | null>;
  declare expiresAt: string;
  declare lastUpdate: CreationOptional<string>;
  declare creationDate: CreationOptional<string>;
}

PendingConnect.init(
  {
    id: { type: DataTypes.TEXT, primaryKey: true },
    UserId: { type: DataTypes.INTEGER, allowNull: false },
    purpose: { type: DataTypes.TEXT, allowNull: false, defaultValue: "signIn" },
    sessionHash: { type: DataTypes.TEXT, allowNull: true },
    kind: { type: DataTypes.TEXT, allowNull: false },
    providerUid: { type: DataTypes.TEXT, allowNull: false },
    externalKey: { type: DataTypes.TEXT, allowNull: false },
    email: { type: DataTypes.TEXT, allowNull: false },
    emailVerified: { type: DataTypes.BOOLEAN, allowNull: true },
    claimName: { type: DataTypes.TEXT, allowNull: true },
    claimGroups: {
      type: DataTypes.TEXT,
      allowNull: true,
      get(this: PendingConnect): string[] {
        const stored = this.getDataValue("claimGroups") as unknown;
        if (typeof stored !== "string" || !stored) return [];
        const parsed = JSON.parse(stored);
        return Array.isArray(parsed) ? parsed.map(String) : [];
      },
      set(this: PendingConnect, values: string[] | null) {
        this.setDataValue("claimGroups", (values ? JSON.stringify(values) : null) as never);
      },
    },
    grantedRoleId: { type: DataTypes.INTEGER, allowNull: true },
    expiresAt: { type: DataTypes.TEXT, allowNull: false },
    lastUpdate: { type: DataTypes.TEXT, allowNull: false },
    creationDate: { type: DataTypes.TEXT, allowNull: false },
  },
  {
    sequelize,
    modelName: "PendingConnect",
    tableName: "PendingConnects",
    timestamps: false,
    noIsoTimestamps: true,
    hooks: {
      beforeCreate(pending) {
        const now = utcNow();
        pending.setDataValue("creationDate", now);
        pending.setDataValue("lastUpdate", now);
      },
    },
  },
);
