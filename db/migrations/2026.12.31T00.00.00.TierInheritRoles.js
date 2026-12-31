// A company may take the roles of its parent company (ADR 0006). Off for every company.
export const up = ({ context: sequelize }) =>
  sequelize.query(`ALTER TABLE "Tiers" ADD COLUMN "inheritRoles" BOOLEAN NOT NULL DEFAULT false`);

export const down = ({ context: sequelize }) =>
  sequelize.query(`ALTER TABLE "Tiers" DROP COLUMN "inheritRoles"`);
