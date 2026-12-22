// A login the connect prompt holds for a few minutes while its person signs in to the account.
export const up = ({ context: sequelize }) =>
  sequelize.transaction(async (transaction) => {
    const statements = [
      `CREATE TABLE "PendingConnects" (
        "id" TEXT PRIMARY KEY,
        "UserId" INTEGER NOT NULL REFERENCES "Users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
        "kind" TEXT NOT NULL,
        "providerUid" TEXT NOT NULL,
        "externalKey" TEXT NOT NULL,
        "email" TEXT NOT NULL,
        "claimName" TEXT,
        "claimGroups" TEXT,
        "grantedRoleId" INTEGER,
        "expiresAt" TEXT NOT NULL,
        "lastUpdate" TEXT NOT NULL,
        "creationDate" TEXT NOT NULL
      )`,
      `CREATE INDEX "PendingConnects_expiresAt" ON "PendingConnects" ("expiresAt")`,
    ];
    for (const statement of statements) await sequelize.query(statement, { transaction });
  });

export const down = ({ context: sequelize }) => sequelize.query(`DROP TABLE "PendingConnects"`);
