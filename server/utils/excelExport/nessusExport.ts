import { Protocol, System } from "../../../db/models";
import { limitExcelCell } from "./excel";
import { NessusOverride } from "~/db/models/nessusOverride";
import { NessusReport } from "~/db/models/nessusReport";
import { NessusReportItem } from "~/db/models/nessusReportItem";
import { NessusCsvHeaders, HeaderLabel } from "~/types/nessus";

type SourceData = { report: NessusReport; item: NessusReportItem };

let protocolMap: Map<number, string> | null = null;

async function preloadProtocolMap(): Promise<void> {
  if (protocolMap) return;
  const protocols = await Protocol.findAll({ attributes: ["id", "name"] });
  protocolMap = new Map(protocols.map((p) => [p.id, p.name]));
}

function protocolFromId(id?: number | null): string {
  if (!protocolMap || !id) return "";
  return protocolMap.get(id) ?? "";
}

function isSkippedStatus(value?: string | null): boolean {
  const normalizedValue = value?.toLowerCase();

  return (
    normalizedValue === "notafinding" ||
    normalizedValue === "notapplicable" ||
    normalizedValue === "not_a_finding" ||
    normalizedValue === "not_applicable"
  );
}

export type NessusSoftwareItem = {
  name: string;
  version: string;
  pluginId: number;
  systems: string[];
};

export type NessusParentObject = {
  isComponent: boolean;
  existingObjects: string[];
};

type NessusSoftwareRow = [
  name: string,
  version: string,
  systems: string,
  pluginId: string,
  component: string,
  systemCount: string,
];

const columnGetters: Record<HeaderLabel, (ct: SourceData) => string> = {
  [NessusCsvHeaders.PluginId]: ({ item }) => String(item.NessusPlugin?.pluginId ?? ""),
  [NessusCsvHeaders.CVE]: (_ct) => "",
  [NessusCsvHeaders.CvssV2]: ({ item }) => String(item.cvssTemporalScore ?? ""),
  [NessusCsvHeaders.CvssV3]: ({ item }) => String(item.cvss3TemporalScore ?? ""),
  [NessusCsvHeaders.Risk]: ({ item }) => String(item.NessusPlugin?.riskFactor ?? ""),
  [NessusCsvHeaders.Host]: ({ report }) =>
    String((report as any).host ?? report.reportHostName ?? ""),
  [NessusCsvHeaders.Protocol]: ({ item }) => String(protocolFromId(item.ProtocolId)),
  [NessusCsvHeaders.Port]: ({ item }) => String(item.port ?? ""),
  [NessusCsvHeaders.Name]: ({ item }) => String(item.NessusPlugin?.pluginName ?? ""),
  [NessusCsvHeaders.Synopsis]: ({ item }) => String(item.NessusPlugin?.synopsis ?? ""),
  [NessusCsvHeaders.Description]: ({ item }) =>
    String(toCsvCell(item.NessusPlugin?.description) ?? ""),
  [NessusCsvHeaders.Solution]: ({ item }) => String(item.NessusPlugin?.solution ?? ""),
  [NessusCsvHeaders.SeeAlso]: ({ item }) => String((item.NessusPlugin as any)?.seeAlso ?? ""),
  [NessusCsvHeaders.PluginOutput]: ({ item }) =>
    String(toCsvCell(limitExcelCell(item.pluginOutput)) ?? ""),
};

function getCveList(item: NessusReportItem): string[] {
  const arr = item.NessusPlugin?.Cves?.map((c) => String(c.cveId)) ?? [];
  return arr.length ? arr : [""];
}

function toCsvCell(raw: string | undefined): string {
  if (!raw) {
    return "";
  }
  let str = raw;
  str = str.replace(/"/g, '""');
  if (/[",\n]/.test(str)) {
    str = `"${str}"`;
  }
  return str;
}

export async function generateNessusCsv(
  reports: NessusReport[],
  overrides: { [id: number]: NessusOverride[][] },
  headers: readonly HeaderLabel[],
  factorOverrides: boolean = true,
): Promise<string> {
  await preloadProtocolMap();

  let csv = headers + "\r\n";

  let cveCol = -1;
  const nonCveHeaders: HeaderLabel[] = [];
  for (let i = 0; i < headers.length; i++) {
    if (headers[i] === NessusCsvHeaders.CVE) cveCol = i;
    else nonCveHeaders.push(headers[i]);
  }

  const gettersForRun = nonCveHeaders.map((h) => columnGetters[h]);

  for (let r = 0; r < reports.length; r++) {
    const report = reports[r];
    const items = report?.NessusReportItems ?? [];

    for (let j = 0; j < items.length; j++) {
      const item = items[j];
      const ct: SourceData = { report, item };

      const baseCells = new Array<string>(nonCveHeaders.length);
      for (let i = 0; i < gettersForRun.length; i++) {
        baseCells[i] = gettersForRun[i](ct);
      }

      const severityColIndex = nonCveHeaders.indexOf(NessusCsvHeaders.Risk);

      const cves = getCveList(item);
      for (let k = 0; k < cves.length; k++) {
        const row = new Array<string>(headers.length);
        let nonIdx = 0;

        if (factorOverrides && item.severityOverride) {
          const overriddenSeverity = severityFromOverride(item.severityOverride);
          if (severityColIndex >= 0) {
            baseCells[severityColIndex] = overriddenSeverity;
          }
        }

        for (let col = 0; col < headers.length; col++) {
          if (col === cveCol) {
            row[col] = cves[k];
          } else {
            row[col] = baseCells[nonIdx++];
          }
        }

        let skipped = false;

        if (factorOverrides && overrides[report.SystemId]) {
          for (const override of overrides[report.SystemId]) {
            if (Array.isArray(override)) {
              for (const sysOverride of override) {
                if (
                  sysOverride.NessusPluginId === item.NessusPluginId &&
                  sysOverride.type.toLowerCase() === "status" &&
                  isSkippedStatus(sysOverride.value)
                ) {
                  skipped = true;
                }
              }
            }
          }
        }

        if (factorOverrides && isSkippedStatus(item.statusOverride)) {
          skipped = true;
        }

        if (!skipped) {
          csv += row.join(",") + "\r\n";
        }
      }
    }
  }

  return csv;
}

function getNames(longName: string): string[] {
  const { base, arch } = splitNameAndArch(longName);
  const archSuffix = arch ? `:${arch}` : "";

  const names: string[] = [];
  const splitName = base.split("-");
  for (let i = splitName.length - 1; i >= 0; i--) {
    names.push(splitName.slice(0, i + 1).join("-") + archSuffix);
  }
  return names;
}

function upsertSoftwareItem(
  itemMap: Map<string, NessusSoftwareItem>,
  name: string,
  version: string,
  pluginId: number,
  system: string,
): void {
  const key = `${name}\0${version}\0${pluginId}`;
  const existing = itemMap.get(key);
  if (existing) {
    if (!existing.systems.includes(system)) {
      existing.systems.push(system);
    }
    return;
  }
  itemMap.set(key, {
    name,
    version,
    pluginId,
    systems: [system],
  });
}

export function getParent(
  printName: string,
  printVersion: string,
  parentItem: string[],
): NessusParentObject {
  const newItem = printName.replaceAll('"', "") + "-" + printVersion.replaceAll('"', "");
  if (parentItem === undefined) {
    const blankNpo: NessusParentObject = {
      isComponent: false,
      existingObjects: [newItem],
    };
    return blankNpo;
  }

  const availableNames = getNames(printName);
  let foundItem: boolean = false;
  for (const testName of availableNames) {
    const testVal = testName + "-" + printVersion.replaceAll('"', "");
    const foundParent = parentItem.find((pi) => pi === testVal);
    if (foundParent) {
      foundItem = true;
      break;
    }
  }

  if (!foundItem) {
    parentItem.push(newItem);
  }

  const npo: NessusParentObject = {
    isComponent: foundItem,
    existingObjects: parentItem,
  };
  return npo;
}

const NESSUS_NOISE_PATTERNS = [
  /^the following\b/i,
  /^here is\b/i,
  /^(?:list of )?installed (?:software|packages)\b/i,
  /^total\s+(?:installed\s+)?(?:software|packages)\b/i,
  /^packages\s+found\b/i,
  /^desired=/i,
  /^\|[/=|]/,
  /^\+{2,}-={2,}/,
  /^[uihrp][ncHWtFU]\s{2,}/,
  /^(?:\*\s*)?(?:note|warning|error|info)\s*:(?:\s+|$)/i,
];

const DPKG_INSTALLED_PREFIX_REGEX = /^[uihrp]i\s+/;
const DPKG_COLUMN_REGEX =
  /^([^\s:]+)(?::([a-z0-9_-]+))?\s+((?:\d+:)?\d\S*)(?:\s+(amd64|x86_64|x64|i386|i686|x86|arm64|aarch64|armhf|armel|riscv64|ppc64el|s390x|all))?(?:\s+.*)?$/i;
const INLINE_ARCH_REGEX =
  /^(?:amd64|x86_64|x64|i386|i686|x86|arm64|aarch64|armhf|armel|riscv64|ppc64el|s390x|64-bit|32-bit)$/i;
const PAREN_ARCH_REGEX =
  /^\((64-bit|32-bit|x64|x86|amd64|arm64|aarch64|i386|i686)\)$/i;
const VERSION_TOKEN_REGEX = /^v?(?:\d+:)?\d[\w.+~^-]*$/i;

function isKnownNoiseLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  return NESSUS_NOISE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function appendArchToName(name: string, arch?: string): string {
  const cleanName = name.trim();
  const cleanArch = arch?.trim().replace(/^:/, "");
  if (!cleanArch || cleanArch.toLowerCase() === "all") {
    return cleanName;
  }
  return `${cleanName}:${cleanArch}`;
}

function splitNameAndArch(quotedName: string): { base: string; arch: string } {
  const unquoted = quotedName.replaceAll('"', "");
  const colonIdx = unquoted.lastIndexOf(":");
  if (colonIdx > 0) {
    const potentialArch = unquoted.slice(colonIdx + 1);
    if (INLINE_ARCH_REGEX.test(potentialArch)) {
      return { base: unquoted.slice(0, colonIdx), arch: potentialArch };
    }
  }
  return { base: unquoted, arch: "" };
}

function stripTrailingBracketTag(text: string, tagPrefix: string): string {
  if (!text.endsWith("]")) {
    return text;
  }
  const openIdx = text.lastIndexOf("[");
  if (openIdx <= 0 || !/\s/.test(text[openIdx - 1])) {
    return text;
  }
  const tagContent = text.slice(openIdx + 1, -1).trim();
  const lowerTag = tagContent.toLowerCase();
  const lowerPrefix = tagPrefix.toLowerCase();
  if (
    lowerTag === lowerPrefix ||
    (lowerTag.startsWith(lowerPrefix) && /\s/.test(tagContent[tagPrefix.length]))
  ) {
    return text.slice(0, openIdx).trimEnd();
  }
  return text;
}

function stripTrailingLiteralCaseInsensitive(text: string, suffix: string): string {
  const lowerText = text.toLowerCase();
  const lowerSuffix = suffix.toLowerCase();
  if (!lowerText.endsWith(lowerSuffix)) {
    return text;
  }
  const prefix = text.slice(0, text.length - suffix.length);
  if (prefix.length === 0 || !/\s$/.test(prefix)) {
    return text;
  }
  return prefix.trimEnd();
}

function extractBracketVersion(text: string): { rawName: string; version: string } | null {
  if (!text.endsWith("]")) {
    return null;
  }
  const openIdx = text.lastIndexOf("[");
  if (openIdx <= 0 || !/\s/.test(text[openIdx - 1])) {
    return null;
  }
  const inside = text.slice(openIdx + 1, -1).trim();
  if (!/^version\s+\S/i.test(inside)) {
    return null;
  }
  const version = inside.slice("version".length).trim();
  const rawName = text.slice(0, openIdx).trimEnd();
  if (!rawName || !version) {
    return null;
  }
  return { rawName, version };
}

function splitLastWhitespaceToken(text: string): { head: string; tail: string } | null {
  let i = text.length - 1;
  while (i >= 0 && /\s/.test(text[i])) {
    i--;
  }
  if (i < 0) return null;
  const tokenEnd = i + 1;

  while (i >= 0 && !/\s/.test(text[i])) {
    i--;
  }
  if (i < 0) return null;
  const tokenStart = i + 1;

  const head = text.slice(0, tokenStart).trimEnd();
  if (!head) return null;

  return {
    head,
    tail: text.slice(tokenStart, tokenEnd),
  };
}

export function extractNameVersion(line: string): { name: string; version: string } | null {
  const rawTrimmed = line.trim();
  if (isKnownNoiseLine(rawTrimmed)) {
    return null;
  }

  const pipeIdx = rawTrimmed.indexOf("|");
  const hasPipe = pipeIdx !== -1;
  const pipeStripped = (hasPipe ? rawTrimmed.slice(0, pipeIdx) : rawTrimmed).trim();
  if (isKnownNoiseLine(pipeStripped)) {
    return null;
  }

  const dpkgPrefixMatch = DPKG_INSTALLED_PREFIX_REGEX.exec(pipeStripped);
  if (dpkgPrefixMatch) {
    const withoutPrefix = pipeStripped.slice(dpkgPrefixMatch[0].length).trim();
    const dpkgListColumnMatch = DPKG_COLUMN_REGEX.exec(withoutPrefix);
    if (dpkgListColumnMatch?.[1] && dpkgListColumnMatch[3]) {
      return {
        name: appendArchToName(dpkgListColumnMatch[1], dpkgListColumnMatch[2]),
        version: dpkgListColumnMatch[3].trim(),
      };
    }
  }

  let cleanedEntry = pipeStripped;
  cleanedEntry = stripTrailingLiteralCaseInsensitive(cleanedEntry, "install ok installed");
  cleanedEntry = stripTrailingBracketTag(cleanedEntry, "installed");
  cleanedEntry = stripTrailingLiteralCaseInsensitive(cleanedEntry, "(installed)");

  if (isKnownNoiseLine(cleanedEntry)) {
    return null;
  }

  const bracketVersion = extractBracketVersion(cleanedEntry);
  if (bracketVersion) {
    return {
      name: bracketVersion.rawName,
      version: bracketVersion.version,
    };
  }

  const debianParenthesizedMatch =
    /^([^\s(:]+)(?::([a-z0-9_-]+))?\s*\(((?:\d+:)?\d[^\s()]*)\)$/i.exec(cleanedEntry);
  if (debianParenthesizedMatch?.[1] && debianParenthesizedMatch[3]) {
    const insideParens = debianParenthesizedMatch[3].trim();
    if (!INLINE_ARCH_REGEX.test(insideParens)) {
      return {
        name: appendArchToName(debianParenthesizedMatch[1], debianParenthesizedMatch[2]),
        version: insideParens,
      };
    }
  }

  const firstToken = hasPipe ? cleanedEntry.split(/\s+/, 1)[0] : cleanedEntry;
  if (firstToken && !/\s/.test(firstToken)) {
    const rhelNvraMatch =
      /^(?:(gpg-pubkey)-([0-9a-f]{8}-[0-9a-f]{8})|([a-z0-9_.+-]+)-((?:\d+:)?[a-z0-9][\w.+~^]*-[\w.+~^]+))$/i.exec(
        firstToken,
      );
    if (rhelNvraMatch?.[1] && rhelNvraMatch[2]) {
      return {
        name: rhelNvraMatch[1],
        version: rhelNvraMatch[2],
      };
    }
    if (rhelNvraMatch?.[3] && rhelNvraMatch[4]) {
      return {
        name: rhelNvraMatch[3],
        version: rhelNvraMatch[4],
      };
    }
    if (!hasPipe) {
      return null;
    }
  }

  let workingEntry = cleanedEntry;
  let trailingBuildSuffix = "";

  const trailingSplit = splitLastWhitespaceToken(workingEntry);
  if (trailingSplit) {
    if (INLINE_ARCH_REGEX.test(trailingSplit.tail) || PAREN_ARCH_REGEX.test(trailingSplit.tail)) {
      workingEntry = trailingSplit.head;
    } else if (/^\(\d[\w.+~^-]*\)$/.test(trailingSplit.tail)) {
      trailingBuildSuffix = ` ${trailingSplit.tail}`;
      workingEntry = trailingSplit.head;
    }
  }

  const versionSplit = splitLastWhitespaceToken(workingEntry);
  if (
    versionSplit &&
    VERSION_TOKEN_REGEX.test(versionSplit.tail) &&
    !INLINE_ARCH_REGEX.test(versionSplit.tail)
  ) {
    const rawName = versionSplit.head;
    const fullVersion = `${versionSplit.tail}${trailingBuildSuffix}`;

    if (!/\s/.test(rawName)) {
      if (rawName.endsWith(":")) {
        return null;
      }
      const colonIdx = rawName.lastIndexOf(":");
      if (colonIdx > 0) {
        const potentialArch = rawName.slice(colonIdx + 1);
        if (INLINE_ARCH_REGEX.test(potentialArch)) {
          return {
            name: appendArchToName(rawName.slice(0, colonIdx), potentialArch),
            version: fullVersion,
          };
        }
        return null;
      }
      return {
        name: rawName,
        version: fullVersion,
      };
    }

    if (/\d[._-]\d/.test(versionSplit.tail) && !rawName.endsWith(":")) {
      return {
        name: rawName,
        version: fullVersion,
      };
    }
  }

  const hasUnbalancedBrackets =
    cleanedEntry.split("[").length !== cleanedEntry.split("]").length ||
    cleanedEntry.split("(").length !== cleanedEntry.split(")").length;

  if (
    cleanedEntry.length <= 512 &&
    !hasUnbalancedBrackets &&
    /\s/.test(cleanedEntry) &&
    /^[a-z]/i.test(cleanedEntry) &&
    !/^[uihrp][ncHiWtFU]\s+/i.test(cleanedEntry) &&
    !/:\s/.test(cleanedEntry)
  ) {
    return {
      name: cleanedEntry,
      version: "",
    };
  }

  return null;
}

function formatOutput(
  longString: string,
  system: string,
  pluginId: number,
  itemMap: Map<string, NessusSoftwareItem>,
): void {
  if (pluginId === 178102) {
    const firstIdx = longString.indexOf("\n - ");
    const secondIdx = firstIdx !== -1 ? longString.indexOf("\n - ", firstIdx + 1) : -1;
    if (secondIdx !== -1) {
      const splitted = longString.split(/\n - /);
      for (const myVal of splitted) {
        const softwareDetails = myVal.split("\n");
        const mySoftware = softwareDetails[0];
        if (mySoftware !== "") {
          const myVersion =
            myVal.split("All Possible Versions")[1]?.split("\n")[0]?.split(":")[1]?.trim() ?? "";
          const printName = `"${mySoftware}"`;
          const printVersion = myVersion ? `"${myVersion}"` : "";
          upsertSoftwareItem(itemMap, printName, printVersion, pluginId, system);
        }
      }
    }
  } else if (pluginId === 22869) {
    const splitted = longString.split(/\n/);
    let rejectedCount = 0;

    for (const myVal of splitted) {
      const parsed = extractNameVersion(myVal.trim());
      if (parsed) {
        const printName = `"${parsed.name}"`;
        const printVersion = `"${parsed.version}"`;
        upsertSoftwareItem(itemMap, printName, printVersion, pluginId, system);
      } else if (!isKnownNoiseLine(myVal)) {
        rejectedCount++;
      }
    }

    if (rejectedCount > 0) {
      logger.info({
        service: "Nessus Export: 22869 non compliant output",
        message: `Skipped ${rejectedCount} unrecognized line(s) in plugin 22869 output`,
      });
    }
  }
}

function getSystemsPrint(systems: string[]): string {
  let returnString = '"';
  let sysCt = 0;
  for (const myStr of systems) {
    returnString += myStr;
    sysCt++;
    if (sysCt < systems.length) {
      returnString += ", ";
    }
  }
  returnString += '"';
  return returnString;
}

export async function generateNessusSW(
  boundaryId: number,
  reports: NessusReport[],
): Promise<NessusSoftwareRow[]> {
  const csvContent: NessusSoftwareRow[] = [
    ["Name", "Version", "Systems", "Plugin ID", "Component", "System Count"],
  ];

  const loadedSystems = await System.findAll({
    where: {
      BoundaryId: boundaryId,
    },
  });

  const systemNameById = new Map<number, string>();
  for (const sys of loadedSystems) {
    if (sys.id && sys.name) {
      systemNameById.set(sys.id, sys.name);
    }
  }

  const softwareMap = new Map<string, NessusSoftwareItem>();

  for (const report of reports) {
    if (!report.NessusReportItems) continue;

    const systemName = report.SystemId ? systemNameById.get(report.SystemId) : undefined;
    if (!systemName) continue;

    for (const row of report.NessusReportItems) {
      if (!row.NessusPlugin || !row.pluginOutput) {
        continue;
      }

      const pluginId = row.NessusPlugin.pluginId;
      // Other potential pluginIds to be consider commented here: 20811, 22869, 97993, 178102
      if (pluginId !== 22869 && pluginId !== 178102) {
        continue;
      }

      formatOutput(row.pluginOutput, systemName, pluginId, softwareMap);
    }
  }

  const reportedSoftware = Array.from(softwareMap.values()).sort((a, b) => {
    const aParts = splitNameAndArch(a.name);
    const bParts = splitNameAndArch(b.name);
    if (aParts.base !== bParts.base) {
      return aParts.base < bParts.base ? -1 : 1;
    }
    if (aParts.arch !== bParts.arch) {
      return aParts.arch < bParts.arch ? -1 : 1;
    }
    return 0;
  });

  let parentItem: string[] = [];

  for (const sw of reportedSoftware) {
    const parentTestComponent = getParent(sw.name, sw.version, parentItem);
    parentItem = parentTestComponent.existingObjects;

    csvContent.push([
      sw.name,
      sw.version,
      getSystemsPrint(sw.systems),
      sw.pluginId.toString(),
      parentTestComponent.isComponent.toString(),
      sw.systems.length.toString(),
    ]);
  }

  return csvContent;
}
