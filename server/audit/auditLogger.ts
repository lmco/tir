import * as winston from "winston";
import DailyRotateFile from "winston-daily-rotate-file";
import { Syslog } from "winston-syslog";
import type { LogConfig } from "~/types/log";

// The least severe level, so no transport of this logger ever filters a line out.
const EVERYTHING = "debug";

export const auditLogger = winston.createLogger({
  levels: winston.config.syslog.levels,
  level: EVERYTHING,
  defaultMeta: { service: "audit" },
  format: winston.format.json(),
  transports: [new winston.transports.Console({ level: EVERYTHING })],
});

let fileKey = "";
let syslogKey = "";

function replaceTransport(
  kind: abstract new (...args: any[]) => winston.transport,
  next?: winston.transport,
) {
  const old = auditLogger.transports.find((transport) => transport instanceof kind);
  if (old) auditLogger.remove(old);
  if (next) auditLogger.add(next);
}

export function syncAuditOutputs(config: LogConfig) {
  const file = {
    filename: "tir-audit-%DATE%.log",
    datePattern: "YYYY-MM-DD",
    zippedArchive: !!config.zipArchive,
    maxSize: `${config.maxSize}m`,
    maxFiles: `${config.maxDays}d`,
    dirname: config.logPath,
    level: EVERYTHING,
  };
  const nextFileKey = config.fileLogEnabled ? JSON.stringify(file) : "";
  if (nextFileKey !== fileKey) {
    replaceTransport(
      DailyRotateFile,
      config.fileLogEnabled ? new DailyRotateFile(file) : undefined,
    );
    fileKey = nextFileKey;
  }

  const syslog = {
    host: config.syslogTarget,
    port: config.syslogPort,
    protocol: "udp4",
    app_name: "TIR",
  };
  const nextSyslogKey = config.syslogLogEnabled ? JSON.stringify(syslog) : "";
  if (nextSyslogKey !== syslogKey) {
    const transport = config.syslogLogEnabled ? new Syslog(syslog) : undefined;
    if (transport) transport.level = EVERYTHING;
    replaceTransport(Syslog, transport);
    syslogKey = nextSyslogKey;
  }
}
