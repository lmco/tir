import { randomUUID } from "node:crypto";

// Moves sign-in onto Identities (ADR 0001, ADR 0003). A stored password becomes a local
// Identity and an external sign-in method becomes an unbound placeholder pinned to the
// providers of that method enabled right now. Passwords are only re-encoded, so no
// SECRET_KEY is needed. Queries that carry a secret run with logging off.
const TAG = "[Identities]";
const EXTERNAL_KINDS = ["ldap", "oidc", "oauth"];
const ADMIN_ROLE_ID = 1;
const NOTIFICATION_CATEGORY = "Sign-in upgrade";
const NOTIFICATION_NAMES_LIMIT = 20;
const LEGACY_ITERATIONS = 600000;
const PHC_PREFIX = `$pbkdf2-sha256$i=${LEGACY_ITERATIONS},pepper=hmac-sha256$`;
const LEGACY_HASH = /^([0-9a-f]{2})+$/i;
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

const toB64 = (bytes) => bytes.toString("base64").replace(/=+$/, "");

export function phcFromLegacy(passwordHex, saltText) {
  if (!passwordHex || !saltText || !LEGACY_HASH.test(passwordHex)) return null;
  // hashPassword handed the salt string itself to PBKDF2, so its UTF-8 bytes are the salt.
  return `${PHC_PREFIX}${toB64(Buffer.from(saltText, "utf8"))}$${toB64(
    Buffer.from(passwordHex, "hex"),
  )}`;
}

export function legacyFromPhc(secret) {
  if (!secret?.startsWith(PHC_PREFIX)) return null;
  const [saltB64, hashB64, ...rest] = secret.slice(PHC_PREFIX.length).split("$");
  if (!saltB64 || !hashB64 || rest.length) return null;
  const saltBytes = Buffer.from(saltB64, "base64");
  const salt = saltBytes.toString("utf8");
  if (!Buffer.from(salt, "utf8").equals(saltBytes)) return null;
  return { password: Buffer.from(hashB64, "base64").toString("hex"), salt };
}

export function utcFromIsoWithZone(stored) {
  if (typeof stored !== "string" || !ISO_WITH_ZONE.test(stored)) return null;
  const instant = new Date(stored);
  return Number.isNaN(instant.getTime()) ? null : instant.toISOString();
}

async function select(sequelize, sql, transaction, replacements = {}) {
  const [rows] = await sequelize.query(sql, { replacements, transaction });
  return rows;
}

async function readConfig(sequelize, key, transaction) {
  const rows = await select(
    sequelize,
    `SELECT value FROM "TirConfigs" WHERE key = :key`,
    transaction,
    {
      key,
    },
  );
  return rows[0]?.value;
}

const isOn = (raw, whenAbsent) => (raw === undefined ? whenAbsent : raw === "true" || raw === "1");

async function providerUid(sequelize, kind, id, now, transaction) {
  const key = `auth:${kind}:${id}:uid`;
  const stored = await readConfig(sequelize, key, transaction);
  if (stored) return stored;
  const uid = randomUUID();
  await sequelize.query(
    `INSERT INTO "TirConfigs" (key, value, "lastUpdate", "creationDate") VALUES (:key, :uid, :now, :now)`,
    { replacements: { key, uid, now }, transaction },
  );
  return uid;
}

async function enabledProviders(sequelize, kind, now, transaction) {
  let ids = [];
  try {
    ids = JSON.parse((await readConfig(sequelize, `auth:${kind}:index`, transaction)) ?? "[]");
  } catch {
    ids = [];
  }
  const providers = [];
  for (const id of ids) {
    const field = (name) => readConfig(sequelize, `auth:${kind}:${id}:${name}`, transaction);
    const uid = await providerUid(sequelize, kind, id, now, transaction);
    if (!isOn(await field("enable"), false)) continue;
    providers.push({
      kind,
      uid,
      label: (await field("label")) || `${kind} ${id}`,
      bindsUnverified: kind === "ldap" || !isOn(await field("requireVerifiedEmail"), true),
    });
  }
  return providers;
}

async function createTable(sequelize, transaction) {
  const postgres = sequelize.getDialect() === "postgres";
  const id = postgres ? "SERIAL PRIMARY KEY" : "INTEGER PRIMARY KEY AUTOINCREMENT";
  const flag = postgres ? "BOOLEAN NOT NULL DEFAULT false" : "TINYINT(1) NOT NULL DEFAULT 0";
  const statements = [
    `CREATE TABLE "Identities" (
      "id" ${id},
      "UserId" INTEGER NOT NULL REFERENCES "Users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "kind" TEXT NOT NULL,
      "providerUid" TEXT,
      "externalKey" TEXT,
      "secret" TEXT,
      "passwordChangedAt" TEXT,
      "placeholder" ${flag},
      "placeholderEmail" TEXT,
      "pinnedProviderUids" TEXT,
      "boundAt" TEXT,
      "rejectedKeys" TEXT,
      "claimName" TEXT,
      "claimGroups" TEXT,
      "grantedRoleId" INTEGER,
      "lastLogin" TEXT,
      "lastUpdate" TEXT NOT NULL,
      "creationDate" TEXT NOT NULL
    )`,
    `CREATE UNIQUE INDEX "Identities_providerUid_externalKey_unique"
      ON "Identities" ("providerUid", "externalKey")
      WHERE "providerUid" IS NOT NULL AND "externalKey" IS NOT NULL`,
    `CREATE UNIQUE INDEX "Identities_UserId_local_unique" ON "Identities" ("UserId") WHERE "kind" = 'local'`,
    `CREATE INDEX "Identities_placeholderEmail" ON "Identities" ("placeholderEmail")`,
    `CREATE INDEX "Identities_UserId" ON "Identities" ("UserId")`,
  ];
  for (const statement of statements) await sequelize.query(statement, { transaction });
}

async function insertIdentity(sequelize, identity, now, transaction) {
  await sequelize.query(
    `INSERT INTO "Identities"
      ("UserId", "kind", "secret", "passwordChangedAt", "placeholder", "placeholderEmail",
       "pinnedProviderUids", "lastUpdate", "creationDate")
     VALUES (:UserId, :kind, :secret, :passwordChangedAt, :placeholder, :placeholderEmail,
       :pinnedProviderUids, :now, :now)`,
    {
      replacements: {
        secret: null,
        passwordChangedAt: null,
        placeholder: false,
        placeholderEmail: null,
        pinnedProviderUids: null,
        ...identity,
        now,
      },
      transaction,
      logging: false,
    },
  );
}

function namesForNotification(names) {
  const shown = names.slice(0, NOTIFICATION_NAMES_LIMIT).join(", ");
  const hidden = names.length - NOTIFICATION_NAMES_LIMIT;
  return hidden > 0 ? `${shown} and ${hidden} more, listed in the migration log` : shown;
}

function notificationMessage(withoutIdentity, accountsWithUnreadablePassword, unverifiedProviders) {
  const parts = ["The sign-in upgrade needs an administrator's attention."];
  if (withoutIdentity.length) {
    parts.push(
      `Accounts left with no way to sign in, until a login is attached or a password is set: ${namesForNotification(
        withoutIdentity.map((account) => account.email),
      )}.`,
    );
  }
  if (accountsWithUnreadablePassword.length) {
    parts.push(
      `Accounts whose stored password could not be read and was removed, so they have no password to fall back on until one is set: ${namesForNotification(
        accountsWithUnreadablePassword,
      )}.`,
    );
  }
  if (unverifiedProviders.length) {
    parts.push(
      `Providers where the first login after the upgrade is matched on an address the provider has not verified: ${namesForNotification(
        unverifiedProviders.map((provider) => `${provider.label} (${provider.kind})`),
      )}. Turn on the verified-email setting, or for LDAP confirm that users cannot edit their own mail attribute.`,
    );
  }
  return parts.join(" ");
}

async function notificationCategoryId(sequelize, now, transaction) {
  const find = () =>
    select(
      sequelize,
      `SELECT id FROM "NotificationCategories" WHERE category = :category`,
      transaction,
      {
        category: NOTIFICATION_CATEGORY,
      },
    );
  const existing = await find();
  if (existing.length) return existing[0].id;
  await sequelize.query(
    `INSERT INTO "NotificationCategories" (id, category, "lastUpdate", "creationDate")
     SELECT COALESCE(MAX(id), 0) + 1, :category, :now, :now FROM "NotificationCategories"`,
    { replacements: { category: NOTIFICATION_CATEGORY, now }, transaction },
  );
  return (await find())[0].id;
}

async function notifyAdmins(sequelize, message, now, transaction) {
  const admins = await select(
    sequelize,
    `SELECT id FROM "Users" WHERE "UserRoleId" = :role`,
    transaction,
    {
      role: ADMIN_ROLE_ID,
    },
  );
  if (!admins.length) return;
  const categoryId = await notificationCategoryId(sequelize, now, transaction);
  await sequelize.query(
    `INSERT INTO "TirNotifications" ("NotificationCategoryId", message, "lastUpdate", "creationDate")
     VALUES (:categoryId, :message, :now, :now)`,
    { replacements: { categoryId, message, now }, transaction },
  );
  const [{ id: notificationId }] = await select(
    sequelize,
    `SELECT MAX(id) AS id FROM "TirNotifications" WHERE "NotificationCategoryId" = :categoryId`,
    transaction,
    { categoryId },
  );
  for (const admin of admins) {
    await sequelize.query(
      `INSERT INTO "TirNotifications_Users" ("TirNotificationId", "UserId", "read")
       VALUES (:notificationId, :userId, :read)`,
      { replacements: { notificationId, userId: admin.id, read: false }, transaction },
    );
  }
}

async function removeNotifications(sequelize, transaction) {
  const category = { category: NOTIFICATION_CATEGORY };
  await sequelize.query(
    `DELETE FROM "TirNotifications" WHERE "NotificationCategoryId" IN
      (SELECT id FROM "NotificationCategories" WHERE category = :category)`,
    { replacements: category, transaction },
  );
  await sequelize.query(`DELETE FROM "NotificationCategories" WHERE category = :category`, {
    replacements: category,
    transaction,
  });
}

function whyNoIdentity(user, method, providersByKind) {
  if (user.password)
    return "its stored password is not in the current format and was not carried over";
  if (method === "local") return "it signs in with Local and has no stored password";
  if (!providersByKind[method].length)
    return `its sign-in method ${method} has no enabled provider`;
  return null;
}

export const up = async ({ context: sequelize }) => {
  const transaction = await sequelize.transaction();
  try {
    const now = new Date().toISOString();
    await createTable(sequelize, transaction);

    const providersByKind = {};
    for (const kind of EXTERNAL_KINDS) {
      providersByKind[kind] = await enabledProviders(sequelize, kind, now, transaction);
    }

    const users = await select(
      sequelize,
      `SELECT id, email, password, salt, "creationMethod", "passwordChangedAt" FROM "Users" ORDER BY id`,
      transaction,
    );
    const withoutIdentity = [];
    const accountsWithUnreadablePassword = [];
    const droppedChangeDates = [];
    const pinnedKinds = [];
    let localCount = 0;
    let placeholderCount = 0;

    for (const user of users) {
      const method = EXTERNAL_KINDS.includes(user.creationMethod) ? user.creationMethod : "local";
      const secret = phcFromLegacy(user.password, user.salt);
      const pinned = method === "local" ? [] : providersByKind[method];
      if (user.password && !secret) accountsWithUnreadablePassword.push(user.email);

      if (secret) {
        const passwordChangedAt = utcFromIsoWithZone(user.passwordChangedAt);
        if (user.passwordChangedAt && !passwordChangedAt) droppedChangeDates.push(user.email);
        await insertIdentity(
          sequelize,
          { UserId: user.id, kind: "local", secret, passwordChangedAt },
          now,
          transaction,
        );
        localCount++;
      }
      if (pinned.length) {
        await insertIdentity(
          sequelize,
          {
            UserId: user.id,
            kind: method,
            placeholder: true,
            placeholderEmail: user.email,
            pinnedProviderUids: JSON.stringify(pinned.map((provider) => provider.uid)),
          },
          now,
          transaction,
        );
        if (!pinnedKinds.includes(method)) pinnedKinds.push(method);
        placeholderCount++;
      }
      if (secret || pinned.length) continue;
      withoutIdentity.push({
        email: user.email,
        reason: whyNoIdentity(user, method, providersByKind),
      });
    }

    const unverifiedProviders = pinnedKinds
      .flatMap((kind) => providersByKind[kind])
      .filter((provider) => provider.bindsUnverified);

    if (
      withoutIdentity.length ||
      accountsWithUnreadablePassword.length ||
      unverifiedProviders.length
    ) {
      await notifyAdmins(
        sequelize,
        notificationMessage(withoutIdentity, accountsWithUnreadablePassword, unverifiedProviders),
        now,
        transaction,
      );
    }

    for (const column of ["password", "salt", "creationMethod", "passwordChangedAt"]) {
      await sequelize.query(`ALTER TABLE "Users" DROP COLUMN "${column}"`, { transaction });
    }
    await transaction.commit();

    console.log(
      `${TAG} Created ${localCount} local and ${placeholderCount} placeholder Identities for ${users.length} account(s).`,
    );
    for (const account of withoutIdentity) {
      console.warn(
        `${TAG} Account ${account.email} has no Identity and cannot sign in: ${account.reason}.`,
      );
    }
    for (const email of accountsWithUnreadablePassword) {
      console.warn(
        `${TAG} Account ${email} had a stored password that is not in the current format. It was not carried over and the account has no password until one is set.`,
      );
    }
    for (const email of droppedChangeDates) {
      console.warn(
        `${TAG} Account ${email} had a password change date that is not an ISO 8601 time with a zone. The password was carried over and the date was not.`,
      );
    }
    for (const provider of unverifiedProviders) {
      const why =
        provider.kind === "ldap" ? "it is an LDAP provider" : "its verified-email setting is off";
      console.warn(
        `${TAG} Provider "${provider.label}" (${provider.kind}, ${provider.uid}) has placeholders pinned to it and binds them on an address it has not verified: ${why}.`,
      );
    }
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
};

function methodFromIdentities(identities) {
  const byId = [...identities].sort((a, b) => a.id - b.id);
  const placeholder = byId.find((identity) => Boolean(identity.placeholder));
  if (placeholder) return placeholder.kind;
  if (byId.some((identity) => identity.kind === "local" && identity.secret)) return "local";
  return byId.find((identity) => identity.kind !== "local")?.kind ?? "local";
}

function whyNotRestoredExactly(owned, local, legacy) {
  if (!owned.length)
    return "has no Identity. It is restored as Local with no password, and a sign-in method, password or password change date it held before the upgrade is not recoverable";
  if (local?.secret && !legacy)
    return "has a password the previous version cannot read. It needs a new one";
  return null;
}

export const down = async ({ context: sequelize }) => {
  const transaction = await sequelize.transaction();
  try {
    const columns = [
      `"password" TEXT`,
      `"salt" TEXT`,
      `"creationMethod" TEXT NOT NULL DEFAULT 'local'`,
      `"passwordChangedAt" TEXT`,
    ];
    for (const column of columns) {
      await sequelize.query(`ALTER TABLE "Users" ADD COLUMN ${column}`, { transaction });
    }

    const identities = await select(
      sequelize,
      `SELECT id, "UserId", kind, secret, "passwordChangedAt", placeholder
       FROM "Identities" ORDER BY id`,
      transaction,
    );
    const users = await select(sequelize, `SELECT id, email FROM "Users" ORDER BY id`, transaction);

    const notRestoredExactly = [];
    let withoutLocalCount = 0;
    for (const { id: userId, email } of users) {
      const owned = identities.filter((identity) => identity.UserId === userId);
      const local = owned.find((identity) => identity.kind === "local");
      const legacy = legacyFromPhc(local?.secret);
      const why = whyNotRestoredExactly(owned, local, legacy);
      if (why) notRestoredExactly.push(`${TAG} Account ${email} ${why}.`);
      if (!owned.length) continue;
      if (!local) withoutLocalCount++;
      await sequelize.query(
        `UPDATE "Users" SET password = :password, salt = :salt, "creationMethod" = :method,
           "passwordChangedAt" = :passwordChangedAt WHERE id = :userId`,
        {
          replacements: {
            password: legacy?.password ?? null,
            salt: legacy?.salt ?? null,
            method: methodFromIdentities(owned),
            passwordChangedAt: local?.passwordChangedAt ?? null,
            userId,
          },
          transaction,
          logging: false,
        },
      );
    }

    await removeNotifications(sequelize, transaction);
    await sequelize.query(`DROP TABLE "Identities"`, { transaction });
    await transaction.commit();

    for (const line of notRestoredExactly) console.warn(line);
    if (withoutLocalCount > 0) {
      console.warn(
        `${TAG} ${withoutLocalCount} account(s) have an Identity but no local one. Each is restored on the sign-in method of its Identity with no password, and a password or password change date any of them held before the upgrade is not recoverable.`,
      );
    }
    console.warn(
      `${TAG} Sign-in methods were rebuilt from the Identities. An account whose external method had no enabled provider at the upgrade is restored as Local, and the Identities do not say which accounts those are.`,
    );
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
};
