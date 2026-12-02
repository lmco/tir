import * as winston from "winston";
import DailyRotateFile from "winston-daily-rotate-file";
import { Syslog } from "winston-syslog";
import { logger } from "~/server/utils/logger";
import type { LogConfig } from "~/types/log";

const LEAST_SEVERE_LEVEL = "debug";

/**
 * The audit log stream. It is separate from the operational logger: it always writes to stdout,
 * and the level chosen for an output on the logging page does not apply to it.
 */
export const auditLogger = winston.createLogger({
  levels: winston.config.syslog.levels,
  level: LEAST_SEVERE_LEVEL,
  defaultMeta: { service: "audit" },
  format: winston.format.json(),
  transports: [new winston.transports.Console({ level: LEAST_SEVERE_LEVEL })],
});

let fileKey = "";
let syslogKey = "";
const failedOutputs = new WeakSet<winston.transport>();
const removedOutputs = new WeakSet<winston.transport>();

type OutputKind = abstract new (...args: any[]) => winston.transport;

function outputName(transport: winston.transport) {
  if (transport instanceof DailyRotateFile) return "file";
  if (transport instanceof Syslog) return "syslog";
  return "console";
}

function restoreAttachment(transport: winston.transport) {
  const wanted = !removedOutputs.has(transport);
  const attached = auditLogger.transports.includes(transport);
  if (wanted && !attached) auditLogger.add(transport);
  if (!wanted && attached) auditLogger.remove(transport);
}

auditLogger.on("error", (error: Error, transport?: winston.transport) => {
  if (!transport) {
    logger.alert({ service: "audit", message: `The audit logger failed: ${error.message}` });
    return;
  }
  // The stream pipe detaches a transport after its error event, and winston attaches a removed
  // one again before it, so the wanted state is restored once the event is over.
  queueMicrotask(() => restoreAttachment(transport));
  if (failedOutputs.has(transport) || removedOutputs.has(transport)) return;
  failedOutputs.add(transport);
  logger.alert({
    service: "audit",
    message: `The audit ${outputName(transport)} output failed: ${error.message}`,
  });
});

// winston-daily-rotate-file never listens for errors on its own stream, so without this a failed
// open or write is thrown as an uncaught exception.
function fileOutput(options: ConstructorParameters<typeof DailyRotateFile>[0]) {
  const transport = new DailyRotateFile(options);
  (transport as any).logStream.on("error", (error: Error) => transport.emit("error", error));
  return transport;
}

const attachedOutput = (kind: OutputKind) =>
  auditLogger.transports.find((transport) => transport instanceof kind);

function hasFailed(kind: OutputKind) {
  const output = attachedOutput(kind);
  return !!output && failedOutputs.has(output);
}

function detachOutput(kind: OutputKind) {
  const old = attachedOutput(kind);
  if (!old) return;
  removedOutputs.add(old);
  auditLogger.remove(old);
}

function syncFileOutput(config: LogConfig) {
  const file = {
    filename: "tir-audit-%DATE%.log",
    datePattern: "YYYY-MM-DD",
    zippedArchive: !!config.zipArchive,
    maxSize: `${config.maxSize}m`,
    maxFiles: `${config.maxDays}d`,
    dirname: config.logPath,
    level: LEAST_SEVERE_LEVEL,
  };
  const nextFileKey = config.fileLogEnabled ? JSON.stringify(file) : "";
  if (nextFileKey === fileKey && !hasFailed(DailyRotateFile)) return;
  detachOutput(DailyRotateFile);
  fileKey = "";
  if (!config.fileLogEnabled) return;
  auditLogger.add(fileOutput(file));
  fileKey = nextFileKey;
}

function syncSyslogOutput(config: LogConfig) {
  const syslog = {
    host: config.syslogTarget,
    port: config.syslogPort,
    protocol: "udp4",
    app_name: "TIR",
  };
  const nextSyslogKey = config.syslogLogEnabled ? JSON.stringify(syslog) : "";
  if (nextSyslogKey === syslogKey && !hasFailed(Syslog)) return;
  detachOutput(Syslog);
  syslogKey = "";
  if (!config.syslogLogEnabled) return;
  const transport = new Syslog(syslog);
  transport.level = LEAST_SEVERE_LEVEL;
  auditLogger.add(transport);
  syslogKey = nextSyslogKey;
}

/** Follows the file and syslog outputs of the operational logger as they are switched on and off. */
export function syncAuditOutputs(config: LogConfig) {
  try {
    syncFileOutput(config);
  } finally {
    syncSyslogOutput(config);
  }
}
