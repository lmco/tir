import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  applySavedAtStart: vi.fn(),
  logError: vi.fn(),
}));
const SYSTEM = vi.hoisted(() => Symbol("audit.system"));

vi.mock("~/server/audit/audit", () => ({ audit: mocks.audit, SYSTEM }));
vi.mock("~/server/audit/settings", () => ({
  auditSettings: () => ({ failurePolicy: "available", trustedProxyDepth: 2, problems: [] }),
}));
vi.mock("~/server/utils/logger", () => ({
  Logger: { applySavedAtStart: mocks.applySavedAtStart },
  logger: { error: mocks.logError },
}));
vi.mock("~/server/utils/file", () => ({ canReadWrite: () => true }));

const pendingPluginsSettle = () => new Promise((resolve) => setImmediate(resolve));

async function startPlugins() {
  vi.resetModules();
  const { signalReady, waitForSignal } = await import("~/server/utils/startupSync");
  const applyLogSettings = (await import("~/server/plugins/02_filelog")).default as any;
  const writeAppStart = (await import("~/server/plugins/03_auditStart")).default as any;
  const otherPluginsStarted = vi.fn();
  waitForSignal("db").then(otherPluginsStarted);
  writeAppStart().catch(() => {});
  applyLogSettings();
  return { migrationsDone: () => signalReady("dbMigrated"), otherPluginsStarted };
}

beforeEach(() => {
  vi.stubGlobal("defineNitroPlugin", (plugin: unknown) => plugin);
  mocks.audit.mockReset();
  mocks.audit.mockResolvedValue(undefined);
  mocks.logError.mockClear();
  mocks.applySavedAtStart.mockReset();
});

describe("app.start at start-up", () => {
  test("is not written before the migrations are done", async () => {
    mocks.applySavedAtStart.mockResolvedValue({ fileLogEnabled: false });
    const { otherPluginsStarted } = await startPlugins();

    await pendingPluginsSettle();

    expect(mocks.applySavedAtStart).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(otherPluginsStarted).not.toHaveBeenCalled();
  });

  test("waits until the saved log settings have been applied", async () => {
    let settingsApplied!: (config: object) => void;
    mocks.applySavedAtStart.mockReturnValue(
      new Promise((resolve) => {
        settingsApplied = resolve;
      }),
    );
    const { migrationsDone } = await startPlugins();

    migrationsDone();
    await pendingPluginsSettle();
    expect(mocks.applySavedAtStart).toHaveBeenCalledOnce();
    expect(mocks.audit).not.toHaveBeenCalled();

    settingsApplied({ fileLogEnabled: false });
    await pendingPluginsSettle();
    expect(mocks.audit).toHaveBeenCalledOnce();
    expect(mocks.audit).toHaveBeenCalledWith(SYSTEM, {
      action: "app.start",
      outcome: "success",
      detail: { failurePolicy: "available", trustedProxyDepth: 2 },
    });
  });

  test("is still written once when the saved log settings cannot be applied", async () => {
    mocks.applySavedAtStart.mockRejectedValue(new Error("no such folder"));
    const { migrationsDone } = await startPlugins();

    migrationsDone();
    await pendingPluginsSettle();

    expect(mocks.logError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("no such folder") }),
    );
    expect(mocks.audit).toHaveBeenCalledOnce();
  });

  test("is written before the other start-up plugins touch the database", async () => {
    mocks.applySavedAtStart.mockResolvedValue({ fileLogEnabled: false });
    let appStartStored!: () => void;
    mocks.audit.mockReturnValue(
      new Promise<void>((resolve) => {
        appStartStored = resolve;
      }),
    );
    const { migrationsDone, otherPluginsStarted } = await startPlugins();

    migrationsDone();
    await pendingPluginsSettle();
    expect(mocks.audit).toHaveBeenCalledOnce();
    expect(otherPluginsStarted).not.toHaveBeenCalled();

    appStartStored();
    await pendingPluginsSettle();
    expect(otherPluginsStarted).toHaveBeenCalledOnce();
  });

  test("does not hold back the other start-up plugins when its write fails", async () => {
    mocks.applySavedAtStart.mockResolvedValue({ fileLogEnabled: false });
    mocks.audit.mockRejectedValue(new Error("audit table missing"));
    const { migrationsDone, otherPluginsStarted } = await startPlugins();

    migrationsDone();
    await pendingPluginsSettle();

    expect(mocks.audit).toHaveBeenCalledOnce();
    expect(otherPluginsStarted).toHaveBeenCalledOnce();
  });

  test("does not hold back the other start-up plugins when the log settings cannot be applied", async () => {
    mocks.applySavedAtStart.mockRejectedValue(new Error("no such folder"));
    const { migrationsDone, otherPluginsStarted } = await startPlugins();

    migrationsDone();
    await pendingPluginsSettle();

    expect(otherPluginsStarted).toHaveBeenCalledOnce();
  });
});
