import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

let logPath: string;

async function startedLogger() {
  vi.resetModules();
  const { Logger, logger } = await import("~/server/utils/logger");
  logger.silent = true;
  Logger.bootstrap();
  return { Logger, logger };
}

const fileOutput = (logger: { transports: unknown[] }) =>
  logger.transports.find((transport) => transport instanceof DailyRotateFile) as
    | DailyRotateFile
    | undefined;

// The file stream opens asynchronously, so it is closed before its folder is removed.
async function closeFileOutput(logger: { transports: unknown[] }) {
  const output = fileOutput(logger);
  if (!output) return;
  const finished = once(output, "finish");
  output.close?.();
  await finished;
}

beforeEach(() => {
  logPath = mkdtempSync(path.join(tmpdir(), "tir-log-"));
  saved.config = {
    fileLogEnabled: true,
    syslogLogEnabled: false,
    logPath,
    syslogTarget: "",
    syslogPort: 514,
    consoleLogLevel: "warning",
    fileLogLevel: "notice",
    syslogLogLevel: "info",
    zipArchive: false,
    maxSize: 10,
    maxDays: 7,
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(logPath, { recursive: true, force: true });
});

describe("the logger at start", () => {
  test("has no file output until the saved settings are applied", async () => {
    const { logger } = await startedLogger();

    expect(fileOutput(logger)).toBeUndefined();
  });

  test("attaches the saved file output with its level and folder", async () => {
    const { Logger, logger } = await startedLogger();

    await Logger.applySavedAtStart();

    expect(fileOutput(logger)?.level).toBe("notice");
    expect(fileOutput(logger)?.dirname).toBe(logPath);
    expect(Logger.config?.consoleLogLevel).toBe("warning");
    await closeFileOutput(logger);
  });

  test("leaves the file output off when the saved settings have it off", async () => {
    saved.config.fileLogEnabled = false;
    const { Logger, logger } = await startedLogger();

    await Logger.applySavedAtStart();

    expect(fileOutput(logger)).toBeUndefined();
  });

  test("still attaches syslog when the file output cannot be set up", async () => {
    const notAFolder = path.join(logPath, "a-file");
    writeFileSync(notAFolder, "");
    saved.config.logPath = path.join(notAFolder, "logs");
    saved.config.syslogLogEnabled = true;
    saved.config.syslogTarget = "127.0.0.1";
    const { Logger, logger } = await startedLogger();

    await expect(Logger.applySavedAtStart()).rejects.toThrow("a-file");

    const syslog = logger.transports.find((transport) => transport instanceof Syslog);
    expect(syslog).toBeDefined();
    expect(fileOutput(logger)).toBeUndefined();
    syslog?.close?.();
  });

  test("keeps the TIR_DEBUG console level over the saved one", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("TIR_DEBUG", "true");
    const { Logger, logger } = await startedLogger();

    await Logger.applySavedAtStart();

    expect(Logger.config?.consoleLogLevel).toBe("debug");
    await closeFileOutput(logger);
  });
});
