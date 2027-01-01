/* eslint-disable no-use-before-define, camelcase */
import {
  Model,
  DataTypes,
  type InferAttributes,
  type InferCreationAttributes,
  type CreationOptional,
  type ForeignKey,
  type NonAttribute,
} from "sequelize";
import type { Boundary } from "./boundary";
import type { Stig } from "./stig";
import type { User } from "./user";

export class Boundary_Stig extends Model<
  InferAttributes<Boundary_Stig>,
  InferCreationAttributes<Boundary_Stig>
> {
  declare BoundaryId: ForeignKey<Boundary["id"]>;
  declare StigId: ForeignKey<Stig["id"]>;
  declare reason: string;
  declare addedBy: ForeignKey<User["id"]> | null;
  declare lastUpdate: CreationOptional<string>;
  declare creationDate: CreationOptional<string>;

  declare Stig?: NonAttribute<Stig>;
  declare addedByUser?: NonAttribute<User | null>;
}

Boundary_Stig.init(
  {
    BoundaryId: {
      type: DataTypes.INTEGER,
      primaryKey: true,
    },
    StigId: {
      type: DataTypes.INTEGER,
      primaryKey: true,
    },
    reason: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    addedBy: {
      type: DataTypes.INTEGER,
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
    modelName: "Boundary_Stig",
    tableName: "Boundary_Stigs",
    timestamps: false,
  },
);
