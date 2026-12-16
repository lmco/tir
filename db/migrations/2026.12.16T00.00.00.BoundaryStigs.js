// Supplemental STIGs: the STIGs a boundary carries from outside its baseline library.
export const up = ({ context: sequelize }) =>
  sequelize.transaction(async (transaction) => {
    const statements = [
      `CREATE TABLE "Boundary_Stigs" (
        "BoundaryId" INTEGER NOT NULL REFERENCES "Boundaries" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
        "StigId" INTEGER NOT NULL REFERENCES "Stigs" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
        "reason" TEXT NOT NULL,
        "addedBy" INTEGER REFERENCES "Users" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
        "lastUpdate" TEXT NOT NULL,
        "creationDate" TEXT NOT NULL,
        PRIMARY KEY ("BoundaryId", "StigId")
      )`,
      `CREATE INDEX "Boundary_Stigs_StigId" ON "Boundary_Stigs" ("StigId")`,
    ];
    for (const statement of statements) await sequelize.query(statement, { transaction });
  });

export const down = ({ context: sequelize }) => sequelize.query(`DROP TABLE "Boundary_Stigs"`);
