/* eslint-disable no-use-before-define */
import {
  Model,
  DataTypes,
  type InferAttributes,
  type InferCreationAttributes,
  type CreationOptional,
} from "sequelize";
import { utcNow } from "./identity";

export class ConnectIntent extends Model<
  InferAttributes<ConnectIntent>,
  InferCreationAttributes<ConnectIntent>
> {
  declare id: string;
  declare UserId: number;
  declare sessionHash: string;
  declare providerKey: string;
  declare expiresAt: string;
  declare lastUpdate: CreationOptional<string>;
  declare creationDate: CreationOptional<string>;
}

ConnectIntent.init(
  {
    id: { type: DataTypes.TEXT, primaryKey: true },
    UserId: { type: DataTypes.INTEGER, allowNull: false },
    sessionHash: { type: DataTypes.TEXT, allowNull: false },
    providerKey: { type: DataTypes.TEXT, allowNull: false },
    expiresAt: { type: DataTypes.TEXT, allowNull: false },
    lastUpdate: { type: DataTypes.TEXT, allowNull: false },
    creationDate: { type: DataTypes.TEXT, allowNull: false },
  },
  {
    sequelize,
    modelName: "ConnectIntent",
    tableName: "ConnectIntents",
    timestamps: false,
    noIsoTimestamps: true,
    hooks: {
      beforeCreate(intent) {
        const now = utcNow();
        intent.setDataValue("creationDate", now);
        intent.setDataValue("lastUpdate", now);
      },
    },
  },
);
