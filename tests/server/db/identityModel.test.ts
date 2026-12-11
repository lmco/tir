import { DataTypes, Sequelize } from "sequelize";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { Identity as IdentityModel } from "../../../db/models/identity";

const CREATED = "2026-12-01T03:30:00.000Z";
const UPDATED = "2026-12-02T04:45:00.000Z";
const LOCAL_OFFSET = "2026-11-30T22:30:00.000-05:00";

const sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
let Identity: typeof IdentityModel;

const storedTimestamps = async () =>
  (
    await sequelize.query(`SELECT "creationDate", "lastUpdate" FROM "Identities" ORDER BY id`)
  )[0] as { creationDate: string; lastUpdate: string }[];

function blankMissingTimestampsLikeTheGlobalHook() {
  sequelize.addHook("beforeValidate", (model) => {
    if (!model.dataValues.creationDate) model.dataValues.creationDate = "";
    if (!model.dataValues.lastUpdate) model.dataValues.lastUpdate = "";
  });
}

beforeAll(async () => {
  vi.stubGlobal("sequelize", sequelize);
  ({ Identity } = await import("../../../db/models/identity"));
  const User = sequelize.define("User", { email: DataTypes.TEXT }, { timestamps: false });
  Identity.belongsTo(User, { foreignKey: { allowNull: false } });
  blankMissingTimestampsLikeTheGlobalHook();
  await sequelize.sync();
  await User.create({ email: "one@test" });
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(CREATED));
  await Identity.destroy({ where: {} });
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await sequelize.close();
});

describe("Identity timestamps", () => {
  test("the model opts out of the global local-offset timestamp hooks", () => {
    expect((Identity.options as { noIsoTimestamps?: boolean }).noIsoTimestamps).toBe(true);
  });

  test("create stamps creationDate and lastUpdate in UTC", async () => {
    await Identity.create({ UserId: 1, kind: "local" });
    expect(await storedTimestamps()).toEqual([{ creationDate: CREATED, lastUpdate: CREATED }]);
  });

  test("create replaces a local-offset value the caller passed", async () => {
    await Identity.create({
      UserId: 1,
      kind: "local",
      creationDate: LOCAL_OFFSET,
      lastUpdate: LOCAL_OFFSET,
    });
    expect(await storedTimestamps()).toEqual([{ creationDate: CREATED, lastUpdate: CREATED }]);
  });

  test("bulkCreate stamps every row, with and without validation or individual hooks", async () => {
    const rows = () => [
      { UserId: 1, kind: "ldap" as const },
      { UserId: 1, kind: "oidc" as const, lastUpdate: LOCAL_OFFSET },
    ];
    await Identity.bulkCreate(rows());
    await Identity.bulkCreate(rows(), { validate: true });
    await Identity.bulkCreate(rows(), { individualHooks: true });
    const stored = await storedTimestamps();
    expect(stored).toHaveLength(6);
    for (const row of stored) expect(row).toEqual({ creationDate: CREATED, lastUpdate: CREATED });
  });

  test("saving a change moves lastUpdate and leaves creationDate", async () => {
    const identity = await Identity.create({ UserId: 1, kind: "oidc" });
    vi.setSystemTime(new Date(UPDATED));
    identity.claimName = "One";
    await identity.save();
    expect(await storedTimestamps()).toEqual([{ creationDate: CREATED, lastUpdate: UPDATED }]);
  });

  test("saving a row loaded without its timestamps does not blank them", async () => {
    await Identity.create({ UserId: 1, kind: "oidc" });
    vi.setSystemTime(new Date(UPDATED));
    const partial = await Identity.findOne({ attributes: ["id", "claimName"] });
    await partial!.update({ claimName: "One" });
    expect(await storedTimestamps()).toEqual([{ creationDate: CREATED, lastUpdate: UPDATED }]);
  });

  test("a bulk update moves lastUpdate and leaves creationDate", async () => {
    await Identity.bulkCreate([
      { UserId: 1, kind: "ldap" },
      { UserId: 1, kind: "oidc" },
    ]);
    vi.setSystemTime(new Date(UPDATED));
    await Identity.update({ claimName: "One" }, { where: {} });
    await Identity.update({ claimName: "Two" }, { where: { kind: "oidc" }, fields: ["claimName"] });
    await Identity.update(
      { claimName: "Three" },
      { where: { kind: "ldap" }, individualHooks: true },
    );
    const stored = await storedTimestamps();
    expect(stored).toHaveLength(2);
    for (const row of stored) expect(row).toEqual({ creationDate: CREATED, lastUpdate: UPDATED });
  });

  test("a bulk update replaces a local-offset lastUpdate the caller passed", async () => {
    await Identity.create({ UserId: 1, kind: "oidc" });
    vi.setSystemTime(new Date(UPDATED));
    await Identity.update({ lastUpdate: LOCAL_OFFSET }, { where: {} });
    expect(await storedTimestamps()).toEqual([{ creationDate: CREATED, lastUpdate: UPDATED }]);
  });
});
