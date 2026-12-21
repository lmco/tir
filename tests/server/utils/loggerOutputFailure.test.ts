import { denyLogWrites } from "../denyLogWrites";
import { once } from "node:events";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import DailyRotateFile from "winston-daily-rotate-file";
import { Syslog } from "winston-syslog";
import type { LogConfig } from "~/types/log";

const saved = vi.hoisted(() => ({ config: {} as LogConfig }));
vi.mock("~/server/utils/config/logConfig", () => ({
  loadLogConfig: () => Promise.resolve({ ...saved.config }),
  saveLogConfig: () => Promise.resolve(),
}));

const runsAsRoot = process.getuid?.() === 0;
let folder: string;
let detach: () => void;

const settings = (overrides: Partial<LogConfig>): LogConfig => ({
  fileLogEnabled: false,
  syslogLogEnabled: false,
  logPath: folder,
  syslogTarget: "127.0.0.1",
  syslogPort: 5514,
  consoleLogLevel: "info",
  fileLogLevel: "info",
  syslogLogLevel: "info",
  zipArchive: false,
  maxSize: 10,
  maxDays: 7,
  ...overrides,
});

async function startedLogger() {
  vi.resetModules();
  const { Logger, logger } = await import("~/server/utils/logger");
  Logger.bootstrap();
  const alert = vi.spyOn(logger, "alert");
  const failureReports = () =>
    alert.mock.calls
      .map(([entry]) => (entry as unknown as { message: string }).message)
      .filter((message) => message.includes("log output failed"));
  detach = () => Logger.applyConfig(settings({}));
  return { Logger, logger, failureReports };
}

const output = <T>(logger: { transports: unknown[] }, kind: abstract new (...args: any[]) => T) =>
  logger.transports.find((transport) => transport instanceof kind) as T | undefined;

async function closeFileOutput(logger: { transports: unknown[] }) {
  const fileOutput = output(logger, DailyRotateFile)!;
  const finished = once(fileOutput, "finish");
  fileOutput.close?.();
  await finished;
}

const afterPendingEvents = () => new Promise((resolve) => setTimeout(resolve, 50));

const logFileText = () =>
  readdirSync(folder)
    .filter((name) => name.startsWith("tir-"))
    .map((name) => readFileSync(path.join(folder, name), "utf8"))
    .join("");

beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  folder = mkdtempSync(path.join(tmpdir(), "tir-log-failure-"));
});

afterEach(() => {
  detach();
  vi.restoreAllMocks();
  chmodSync(folder, 0o755);
  rmSync(folder, { recursive: true, force: true });
});

describe("a file log output that cannot open its file", () => {
  test.skipIf(runsAsRoot)("is reported once and names the file output", async () => {
    denyLogWrites(folder);
    const { Logger, logger, failureReports } = await startedLogger();

    Logger.applyConfig(settings({ fileLogEnabled: true }));
    const failed = output(logger, DailyRotateFile);
    await vi.waitFor(() => expect(failureReports()).toHaveLength(1));
    logger.info({ service: "test", message: "logged after the failure" });
    logger.info({ service: "test", message: "logged after the failure again" });
    await afterPendingEvents();

    expect(failureReports()).toEqual([
      expect.stringMatching(/^The file log output failed: EACCES: .*tir-/),
    ]);
    expect(failed).toBeDefined();
    expect(output(logger, DailyRotateFile)).toBe(failed);
  });

  test.skipIf(runsAsRoot)("is reported when the saved settings are applied at start", async () => {
    denyLogWrites(folder);
    saved.config = settings({ fileLogEnabled: true });
    const { Logger, failureReports } = await startedLogger();

    await expect(Logger.applySavedAtStart()).resolves.toMatchObject({ fileLogEnabled: true });

    await vi.waitFor(() => expect(failureReports()).toHaveLength(1));
  });

  test.skipIf(runsAsRoot)(
    "is attached afresh when the same settings are applied again after the failure",
    async () => {
      const restoreWrites = denyLogWrites(folder);
      const { Logger, logger, failureReports } = await startedLogger();
      const sameSettings = settings({ fileLogEnabled: true });
      Logger.applyConfig(sameSettings);
      await vi.waitFor(() => expect(failureReports()).toHaveLength(1));
      await afterPendingEvents();
      const failed = output(logger, DailyRotateFile);
      expect(failed).toBeDefined();

      restoreWrites();
      Logger.applyConfig({ ...sameSettings });
      logger.info({ service: "test", message: "written after the folder was repaired" });

      expect(output(logger, DailyRotateFile)).not.toBe(failed);
      await vi.waitFor(() => expect(logFileText()).toContain("written after the folder"));
      expect(failureReports()).toHaveLength(1);
      await closeFileOutput(logger);
    },
  );

  test("is left in place when the same settings are applied and it has not failed", async () => {
    const { Logger, logger } = await startedLogger();
    const sameSettings = settings({ fileLogEnabled: true });
    Logger.applyConfig(sameSettings);
    const attached = output(logger, DailyRotateFile);

    Logger.applyConfig({ ...sameSettings });

    expect(output(logger, DailyRotateFile)).toBe(attached);
    await closeFileOutput(logger);
  });
});

describe("a syslog output that fails", () => {
  test("is reported once and names the syslog output", async () => {
    const { Logger, logger, failureReports } = await startedLogger();
    Logger.applyConfig(settings({ syslogLogEnabled: true }));
    const syslog = output(logger, Syslog)!;

    syslog.emit("error", new Error("getaddrinfo ENOTFOUND syslog.invalid"));
    syslog.emit("error", new Error("getaddrinfo ENOTFOUND syslog.invalid"));

    await afterPendingEvents();
    logger.info({ service: "test", message: "logged after the failure" });
    syslog.emit("error", new Error("getaddrinfo ENOTFOUND syslog.invalid"));
    await afterPendingEvents();

    expect(failureReports()).toEqual([
      "The syslog log output failed: getaddrinfo ENOTFOUND syslog.invalid",
    ]);
    expect(logger.transports.filter((transport) => transport instanceof Syslog)).toEqual([syslog]);
  });

  test("is attached afresh when the same settings are applied again after the failure", async () => {
    const { Logger, logger, failureReports } = await startedLogger();
    const sameSettings = settings({ syslogLogEnabled: true });
    Logger.applyConfig(sameSettings);
    const failed = output(logger, Syslog)!;
    failed.emit("error", new Error("getaddrinfo ENOTFOUND syslog.invalid"));

    await afterPendingEvents();

    Logger.applyConfig({ ...sameSettings });
    const replacement = output(logger, Syslog)!;
    replacement.emit("error", new Error("send EPERM"));

    expect(replacement).not.toBe(failed);
    expect(failureReports()).toEqual([
      "The syslog log output failed: getaddrinfo ENOTFOUND syslog.invalid",
      "The syslog log output failed: send EPERM",
    ]);
  });

  test("stays removed and unreported when it fails after the settings turned it off", async () => {
    const { Logger, logger, failureReports } = await startedLogger();
    Logger.applyConfig(settings({ syslogLogEnabled: true }));
    const removed = output(logger, Syslog)!;
    Logger.applyConfig(settings({ syslogLogEnabled: false }));

    removed.emit("error", new Error("getaddrinfo ENOTFOUND syslog.invalid"));
    await afterPendingEvents();

    expect(output(logger, Syslog)).toBeUndefined();
    expect(failureReports()).toEqual([]);
  });
});

describe("an error of the logger itself, with no output to name", () => {
  test("is reported on the console and not as a failed output", async () => {
    const { logger, failureReports } = await startedLogger();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    logger.end();

    expect(() => logger.info({ service: "test", message: "logged after the end" })).not.toThrow();
    await afterPendingEvents();

    expect(consoleError.mock.calls).toEqual([["The logger failed: write after end"]]);
    expect(failureReports()).toEqual([]);
  });
});
