// A boundary may take the roles of its company (ADR 0006). Off for every boundary.
export const up = ({ context: sequelize }) =>
  sequelize.query(
    `ALTER TABLE "Boundaries" ADD COLUMN "inheritRoles" BOOLEAN NOT NULL DEFAULT false`,
  );

export const down = ({ context: sequelize }) =>
  sequelize.query(`ALTER TABLE "Boundaries" DROP COLUMN "inheritRoles"`);
