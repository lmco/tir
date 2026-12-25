import { denyLogWrites } from "../denyLogWrites";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import DailyRotateFile from "winston-daily-rotate-file";
import { Syslog } from "winston-syslog";
import { auditLogger, syncAuditOutputs } from "../../../server/audit/auditLogger";
import type { LogConfig } from "../../../types/log";

const operationalLogger = vi.hoisted(() => ({ alert: vi.fn() }));
vi.mock("~/server/utils/logger", () => ({ logger: operationalLogger }));

const outputs = (overrides: Partial<LogConfig>): LogConfig => ({
  fileLogEnabled: false,
  syslogLogEnabled: false,
  logPath: "",
  syslogTarget: "127.0.0.1",
  syslogPort: 5514,
  consoleLogLevel: "info",
  fileLogLevel: "info",
  syslogLogLevel: "info",
  zipArchive: false,
  maxSize: 20,
  maxDays: 14,
  ...overrides,
});

const runsAsRoot = process.getuid?.() === 0;
let folder: string;

const output = <T>(kind: abstract new (...args: any[]) => T) =>
  auditLogger.transports.find((transport) => transport instanceof kind) as T | undefined;

const attachedCount = (transport: unknown) =>
  auditLogger.transports.filter((attached) => attached === transport).length;

const afterPendingEvents = () => new Promise((resolve) => setTimeout(resolve, 50));

const auditFileText = () =>
  readdirSync(folder)
    .filter((name) => name.startsWith("tir-audit-"))
    .map((name) => readFileSync(join(folder, name), "utf8"))
    .join("");

beforeEach(() => {
  operationalLogger.alert.mockClear();
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  folder = mkdtempSync(join(tmpdir(), "tir-audit-output-"));
});

afterEach(() => {
  syncAuditOutputs(outputs({}));
  vi.restoreAllMocks();
  chmodSync(folder, 0o755);
  rmSync(folder, { recursive: true, force: true });
});

describe("an audit output that fails", () => {
  test.skipIf(runsAsRoot)(
    "is reported through the operational logger when the log folder is read-only",
    async () => {
      denyLogWrites(folder);
      syncAuditOutputs(outputs({ fileLogEnabled: true, logPath: folder }));

      auditLogger.info({ message: "user.role.change success" });

      await vi.waitFor(() => expect(operationalLogger.alert).toHaveBeenCalledTimes(1));
      expect(operationalLogger.alert).toHaveBeenCalledWith({
        service: "audit",
        message: expect.stringMatching(/^The audit file output failed: EACCES: .*tir-audit-/),
      });
    },
  );

  test.skipIf(runsAsRoot)(
    "stays attached and is reported once when more entries are written to it",
    async () => {
      denyLogWrites(folder);
      syncAuditOutputs(outputs({ fileLogEnabled: true, logPath: folder }));
      const failed = output(DailyRotateFile);
      await vi.waitFor(() => expect(operationalLogger.alert).toHaveBeenCalledTimes(1));

      auditLogger.info({ message: "written after the failure" });
      auditLogger.info({ message: "written after the failure again" });
      await afterPendingEvents();

      expect(failed).toBeDefined();
      expect(attachedCount(failed)).toBe(1);
      expect(operationalLogger.alert).toHaveBeenCalledTimes(1);
    },
  );

  test.skipIf(runsAsRoot)("is removed when its settings turn it off", async () => {
    denyLogWrites(folder);
    syncAuditOutputs(outputs({ fileLogEnabled: true, logPath: folder }));
    await vi.waitFor(() => expect(operationalLogger.alert).toHaveBeenCalledTimes(1));
    await afterPendingEvents();

    syncAuditOutputs(outputs({}));

    expect(output(DailyRotateFile)).toBeUndefined();
  });

  test("names the syslog output", () => {
    syncAuditOutputs(outputs({ syslogLogEnabled: true }));
    const syslog = auditLogger.transports.find((transport) => transport instanceof Syslog)!;

    syslog.emit("error", new Error("getaddrinfo ENOTFOUND syslog.invalid"));

    expect(operationalLogger.alert).toHaveBeenCalledWith({
      service: "audit",
      message: "The audit syslog output failed: getaddrinfo ENOTFOUND syslog.invalid",
    });
  });

  test.skipIf(runsAsRoot)(
    "is attached afresh when the same settings are synced again after the failure",
    async () => {
      const settings = outputs({ fileLogEnabled: true, logPath: folder });
      const restoreWrites = denyLogWrites(folder);
      syncAuditOutputs(settings);
      auditLogger.info({ message: "lost while the folder was read-only" });
      await vi.waitFor(() => expect(operationalLogger.alert).toHaveBeenCalledTimes(1));

      restoreWrites();
      syncAuditOutputs(settings);
      auditLogger.info({ message: "written after the folder was repaired" });

      await vi.waitFor(() => expect(auditFileText()).toContain("written after the folder"));
      expect(operationalLogger.alert).toHaveBeenCalledTimes(1);
    },
  );

  test("is reported once for a syslog output that keeps failing and stays attached", async () => {
    syncAuditOutputs(outputs({ syslogLogEnabled: true }));
    const syslog = output(Syslog)!;

    syslog.emit("error", new Error("getaddrinfo ENOTFOUND syslog.invalid"));
    syslog.emit("error", new Error("Not running"));
    await afterPendingEvents();

    expect(operationalLogger.alert).toHaveBeenCalledTimes(1);
    expect(attachedCount(syslog)).toBe(1);
  });

  test("is replaced for syslog when the same settings are synced again after the failure", async () => {
    const settings = outputs({ syslogLogEnabled: true });
    syncAuditOutputs(settings);
    const failed = output(Syslog)!;
    failed.emit("error", new Error("getaddrinfo ENOTFOUND syslog.invalid"));
    await afterPendingEvents();

    syncAuditOutputs({ ...settings });

    expect(output(Syslog)).toBeDefined();
    expect(output(Syslog)).not.toBe(failed);
    expect(attachedCount(failed)).toBe(0);
  });

  test("is left in place when the same settings are synced and it has not failed", () => {
    const settings = outputs({ syslogLogEnabled: true });
    syncAuditOutputs(settings);
    const attached = output(Syslog);

    syncAuditOutputs({ ...settings });

    expect(output(Syslog)).toBe(attached);
  });

  test("stays removed and is not reported when it fails after its settings turned it off", async () => {
    syncAuditOutputs(outputs({ syslogLogEnabled: true }));
    const removed = output(Syslog)!;
    syncAuditOutputs(outputs({}));

    removed.emit("error", new Error("getaddrinfo ENOTFOUND syslog.invalid"));
    await afterPendingEvents();

    expect(output(Syslog)).toBeUndefined();
    expect(operationalLogger.alert).not.toHaveBeenCalled();
  });
});

describe("an audit logger error that names no output", () => {
  test("is reported as a failure of the audit logger and not of the console output", () => {
    auditLogger.emit("error", new Error("write after end"));

    expect(operationalLogger.alert).toHaveBeenCalledTimes(1);
    expect(operationalLogger.alert).toHaveBeenCalledWith({
      service: "audit",
      message: "The audit logger failed: write after end",
    });
  });
});

describe("an audit file output that cannot be set up", () => {
  const movedToUnusableFolder = () =>
    outputs({ fileLogEnabled: true, logPath: join(folder, "a|b") });

  test("is thrown to the caller and stops the output to the folder it was moved from", async () => {
    syncAuditOutputs(outputs({ fileLogEnabled: true, logPath: folder }));
    auditLogger.info({ message: "written before the move" });
    await vi.waitFor(() => expect(auditFileText()).toContain("written before the move"));

    expect(() => syncAuditOutputs(movedToUnusableFolder())).toThrow(/invalid character/);
    auditLogger.info({ message: "written after the failed move" });
    await afterPendingEvents();

    expect(output(DailyRotateFile)).toBeUndefined();
    expect(auditFileText()).not.toContain("written after the failed move");
  });

  test("is tried again, and the earlier folder is used again once the settings name it", async () => {
    const earlier = outputs({ fileLogEnabled: true, logPath: folder });
    syncAuditOutputs(earlier);
    expect(() => syncAuditOutputs(movedToUnusableFolder())).toThrow(/invalid character/);

    expect(() => syncAuditOutputs(movedToUnusableFolder())).toThrow(/invalid character/);
    syncAuditOutputs({ ...earlier });
    auditLogger.info({ message: "written after moving back" });

    await vi.waitFor(() => expect(auditFileText()).toContain("written after moving back"));
  });

  test("leaves the output it replaced removed and unreported when that one fails later", async () => {
    syncAuditOutputs(outputs({ fileLogEnabled: true, logPath: folder }));
    const replaced = output(DailyRotateFile)!;
    expect(() => syncAuditOutputs(movedToUnusableFolder())).toThrow(/invalid character/);

    replaced.emit("error", new Error("EIO: i/o error, write"));
    await afterPendingEvents();

    expect(attachedCount(replaced)).toBe(0);
    expect(operationalLogger.alert).not.toHaveBeenCalled();
  });

  test("is thrown to the caller after a syslog output is turned off", () => {
    syncAuditOutputs(outputs({ syslogLogEnabled: true }));

    expect(() =>
      syncAuditOutputs(outputs({ fileLogEnabled: true, logPath: join(folder, "a|b") })),
    ).toThrow(/invalid character/);

    expect(output(Syslog)).toBeUndefined();
  });

  test("is thrown to the caller after a syslog output is pointed at a new target", () => {
    syncAuditOutputs(outputs({ syslogLogEnabled: true, syslogTarget: "127.0.0.1" }));
    const previous = output(Syslog);
    writeFileSync(join(folder, "regular-file"), "");
    const underAFile = join(folder, "regular-file", "logs");

    expect(() =>
      syncAuditOutputs(
        outputs({
          fileLogEnabled: true,
          logPath: underAFile,
          syslogLogEnabled: true,
          syslogTarget: "127.0.0.2",
        }),
      ),
    ).toThrow(process.platform === "win32" ? /ENOENT/ : /ENOTDIR/);

    expect(output(Syslog)).not.toBe(previous);
    expect((output(Syslog) as any).host).toBe("127.0.0.2");
    expect(attachedCount(previous)).toBe(0);
  });
});
