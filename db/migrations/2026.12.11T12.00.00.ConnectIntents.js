// A profile connect started by one session, and the login it returns held until that session confirms it.
export const up = ({ context: sequelize }) =>
  sequelize.transaction(async (transaction) => {
    const statements = [
      `CREATE TABLE "ConnectIntents" (
        "id" TEXT PRIMARY KEY,
        "UserId" INTEGER NOT NULL REFERENCES "Users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
        "sessionHash" TEXT NOT NULL,
        "providerKey" TEXT NOT NULL,
        "expiresAt" TEXT NOT NULL,
        "lastUpdate" TEXT NOT NULL,
        "creationDate" TEXT NOT NULL
      )`,
      `CREATE INDEX "ConnectIntents_expiresAt" ON "ConnectIntents" ("expiresAt")`,
      `ALTER TABLE "PendingConnects" ADD COLUMN "purpose" TEXT NOT NULL DEFAULT 'signIn'`,
      `ALTER TABLE "PendingConnects" ADD COLUMN "sessionHash" TEXT`,
      `ALTER TABLE "PendingConnects" ADD COLUMN "emailVerified" BOOLEAN`,
    ];
    for (const statement of statements) await sequelize.query(statement, { transaction });
  });

export const down = ({ context: sequelize }) =>
  sequelize.transaction(async (transaction) => {
    const statements = [
      `DELETE FROM "PendingConnects" WHERE "purpose" <> 'signIn'`,
      `ALTER TABLE "PendingConnects" DROP COLUMN "emailVerified"`,
      `ALTER TABLE "PendingConnects" DROP COLUMN "sessionHash"`,
      `ALTER TABLE "PendingConnects" DROP COLUMN "purpose"`,
      `DROP TABLE "ConnectIntents"`,
    ];
    for (const statement of statements) await sequelize.query(statement, { transaction });
  });
