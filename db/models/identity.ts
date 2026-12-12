/* eslint-disable no-use-before-define */
import {
  Model,
  DataTypes,
  type InferAttributes,
  type InferCreationAttributes,
  type CreationOptional,
  type ForeignKey,
  type NonAttribute,
  type UpdateOptions,
} from "sequelize";
import { utcNow } from "../utcNow";
import type { User } from "./user";

export const IDENTITY_KINDS = ["local", "ldap", "oidc", "oauth"] as const;
export type IdentityKind = (typeof IDENTITY_KINDS)[number];

export interface RejectedKey {
  providerUid: string;
  externalKey: string;
}

function parseArray(stored: unknown): unknown[] {
  if (typeof stored !== "string" || !stored) return [];
  try {
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const isRejectedKey = (value: any): value is RejectedKey =>
  typeof value?.providerUid === "string" && typeof value?.externalKey === "string";

function jsonColumn<T>(
  name: "pinnedProviderUids" | "rejectedKeys" | "claimGroups",
  read: (stored: unknown[]) => T[],
) {
  return {
    type: DataTypes.TEXT,
    allowNull: true,
    get(this: Identity): T[] {
      return read(parseArray(this.getDataValue(name)));
    },
    set(this: Identity, values: T[] | null) {
      this.setDataValue(name, (values ? JSON.stringify(values) : null) as never);
    },
  };
}

const listColumn = (name: "pinnedProviderUids" | "claimGroups") =>
  jsonColumn(name, (stored) => stored.map(String));

const rejectedKeysColumn = () =>
  jsonColumn("rejectedKeys", (stored) =>
    stored
      .filter(isRejectedKey)
      .map(({ providerUid, externalKey }) => ({ providerUid, externalKey })),
  );

function stampCreated(identity: Identity) {
  const now = utcNow();
  identity.setDataValue("creationDate", now);
  identity.setDataValue("lastUpdate", now);
}

export class Identity extends Model<InferAttributes<Identity>, InferCreationAttributes<Identity>> {
  declare id: CreationOptional<number>;
  declare UserId: ForeignKey<User["id"]>;
  declare kind: IdentityKind;
  declare providerUid: CreationOptional<string | null>;
  declare externalKey: CreationOptional<string | null>;
  declare secret: CreationOptional<string | null>;
  declare passwordChangedAt: CreationOptional<string | null>;
  declare placeholder: CreationOptional<boolean>;
  declare placeholderEmail: CreationOptional<string | null>;
  declare pinnedProviderUids: CreationOptional<string[]>;
  declare boundAt: CreationOptional<string | null>;
  declare rejectedKeys: CreationOptional<RejectedKey[]>;
  declare claimName: CreationOptional<string | null>;
  declare claimGroups: CreationOptional<string[]>;
  declare grantedRoleId: CreationOptional<number | null>;
  declare lastLogin: CreationOptional<string | null>;
  declare lastUpdate: CreationOptional<string>;
  declare creationDate: CreationOptional<string>;

  declare User?: NonAttribute<User>;
}

Identity.init(
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    kind: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    providerUid: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    externalKey: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    secret: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    passwordChangedAt: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    placeholder: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    placeholderEmail: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    pinnedProviderUids: listColumn("pinnedProviderUids"),
    boundAt: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    rejectedKeys: rejectedKeysColumn(),
    claimName: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    claimGroups: listColumn("claimGroups"),
    grantedRoleId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    lastLogin: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    lastUpdate: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    creationDate: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
  },
  {
    sequelize,
    modelName: "Identity",
    tableName: "Identities",
    timestamps: false,
    noIsoTimestamps: true,
    hooks: {
      beforeCreate(identity) {
        stampCreated(identity);
      },
      beforeBulkCreate(identities) {
        identities.forEach(stampCreated);
      },
      beforeUpdate(identity) {
        identity.setDataValue("lastUpdate", utcNow());
      },
      beforeBulkUpdate(options) {
        const update = options as UpdateOptions & { attributes: Record<string, unknown> };
        update.attributes = { ...update.attributes, lastUpdate: utcNow() };
        // Model.update writes only the attributes named in options.fields.
        update.fields = [...new Set([...(update.fields ?? []), "lastUpdate"])];
      },
    },
  },
);
