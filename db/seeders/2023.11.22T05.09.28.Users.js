import { DateTime } from "luxon";
import { generateSalt, hashPassword } from "../../server/utils/hash.js";
import { phcFromLegacy } from "../migrations/2026.12.10T12.00.00.Identities.js";
const now = DateTime.now().toISO();
const utcNow = new Date().toISOString();
if (!process.env.INIT_PASSWORD) {
  throw new Error("INIT_PASSWORD environment variable not set.");
}
const secretKey = process.env.SECRET_KEY || process.env.NUXT_SECRET_KEY;
if (!secretKey) {
  throw new Error("SECRET_KEY environment variable not set.");
}
const localSecret = () => {
  const salt = generateSalt();
  return phcFromLegacy(hashPassword(process.env.INIT_PASSWORD, salt, secretKey), salt);
};
const users = [
  {
    id: 1,
    firstName: "Tir",
    lastName: "Admin",
    email: "admin@tir.local",
    UserRoleId: 1,
    creationDate: now,
    lastUpdate: now,
  },
  {
    id: 2,
    firstName: "Tir",
    lastName: "User",
    email: "user@tir.local",
    UserRoleId: 2,
    creationDate: now,
    lastUpdate: now,
  },
];
const localIdentities = () =>
  users.map((user) => ({
    UserId: user.id,
    kind: "local",
    secret: localSecret(),
    placeholder: false,
    creationDate: utcNow,
    lastUpdate: utcNow,
  }));
export const up = async ({ context: sequelize }) => {
  const queryInterface = sequelize.getQueryInterface();
  await sequelize.transaction(async (transaction) => {
    await queryInterface.bulkInsert("Users", users, { logging: false, transaction });
    await queryInterface.bulkInsert("Identities", localIdentities(), {
      logging: false,
      transaction,
    });

    if (sequelize.getDialect() !== "postgres") return;
    await sequelize.query(
      `
      SELECT setval(
        pg_get_serial_sequence('"Users"', 'id'),
        (SELECT MAX(id) FROM "Users")
      );
    `,
      { transaction },
    );
  });
};
export const down = async ({ context: sequelize }) => {
  await sequelize.getQueryInterface().bulkDelete("Identities", { UserId: users.map((s) => s.id) });
  await sequelize.getQueryInterface().bulkDelete("Users", { id: users.map((s) => s.id) });
};
