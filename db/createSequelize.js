import { promisify } from "node:util";
import { Sequelize, Transaction } from "sequelize";

const SQLITE_BUSY_TIMEOUT_MS = 5000;

export function createSequelize(dbConfig, options = {}) {
  if (dbConfig.dialect === "sqlite") {
    const sequelize = new Sequelize({
      dialect: "sqlite",
      storage: dbConfig.storage,
      transactionType: Transaction.TYPES.IMMEDIATE,
      ...options,
    });
    applySqlitePragmas(sequelize);
    return sequelize;
  }
  return new Sequelize(dbConfig.database, dbConfig.username, dbConfig.password, {
    dialect: "postgres",
    dialectOptions: {
      ssl: {
        require: true,
        rejectUnauthorized: false,
      },
    },
    host: dbConfig.host,
    port: dbConfig.port,
    ...options,
  });
}

// Sequelize 6 opens one sqlite connection per transaction and never fires
// afterConnect for sqlite, so the pragmas have to be applied here. The pending
// setup is cached on the connection so concurrent callers all wait for it, and
// dropped on failure so the next caller retries.
function applySqlitePragmas(sequelize) {
  const manager = sequelize.connectionManager;
  const getConnection = manager.getConnection.bind(manager);
  manager.getConnection = async (connectionOptions) => {
    const connection = await getConnection(connectionOptions);
    connection.pragmasReady ??= runPragmas(connection).catch((error) => {
      delete connection.pragmasReady;
      throw error;
    });
    await connection.pragmasReady;
    return connection;
  };
}

async function runPragmas(connection) {
  const run = promisify(connection.run.bind(connection));
  await run(`PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS}`);
  await run("PRAGMA journal_mode=WAL");
}
