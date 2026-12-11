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
  const names: string[] = [];
  const splitName = longName.split("-");
  for (let i = splitName.length - 1; i >= 0; i--) {
    let myName = "";
    for (let j = 0; j <= i; j++) {
      myName += splitName[j].replaceAll('"', "");
      if (j < i) {
        myName += "-";
      }
    }
    names.push(myName);
  }
  return names;
}

function addSoftwareSystem(
  name: string,
  version: string,
  pluginId: number,
  currentItems: NessusSoftwareItem[],
  system: string,
): [string[], boolean] {
  const myItem = currentItems.find(
    (nsi) =>
      `${nsi.name}-${nsi.version}-${nsi.pluginId.toString()}` ===
      `${name}-${version}-${pluginId.toString()}`,
  );
  if (myItem) {
    const mySystems = myItem.systems;
    if (!mySystems.includes(system)) {
      mySystems.push(system);
    }
    return [mySystems, true];
  } else {
    return [[system], false];
  }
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
  /^desired=/i,
  /^\|[/=|]/,
  /^\+{2,}-={2,}/,
  /^(?:rc|un|pn|in|ic|pc)\s{2,}/,
  /^(?:\*\s*)?(?:note|warning|error|info)\s*:(?:\s+|$)/i,
];

const INLINE_ARCH_REGEX = /^(?:amd64|arm64|armhf|armel|i386|all|s390x|ppc64el|riscv64|x64|x86|32-bit|64-bit)$/i;
const PAREN_ARCH_REGEX = /^\((amd64|arm64|armhf|armel|i386|all|s390x|ppc64el|riscv64|x64|x86|32-bit|64-bit)(?:\s+([^()]+))?\)$/i;
const DPKG_INSTALLED_PREFIX_REGEX = /^(?:ii|hi|ai)\s+/;
const DPKG_COLUMN_REGEX = /^([a-z0-9.+-]+)(?::([a-z0-9_-]+))?\s+((?:\d+:)?\d\S*)\s+([a-z0-9_-]+)\s+\S/i;
const VERSION_TOKEN_REGEX = /^v?\d\S*$/i;

function isKnownNoiseLine(line: string): boolean {
  const trimmed = line.trim();
  return !trimmed || NESSUS_NOISE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function appendArchToName(name: string, arch?: string): string {
  const cleanName = name.trim();
  const cleanArch = arch?.trim().replace(/^:/, "");
  return cleanArch ? `${cleanName}:${cleanArch}` : cleanName;
}

function stripTrailingBracketTag(input: string, prefixLower: string): string {
  if (!input.endsWith("]")) {
    return input;
  }
  const openIdx = input.lastIndexOf("[");
  if (openIdx <= 0) {
    return input;
  }
  const inside = input.slice(openIdx + 1, -1).trim().toLowerCase();
  if (!inside.startsWith(prefixLower)) {
    return input;
  }
  const before = input.slice(0, openIdx);
  return /\s$/.test(before) ? before.trimEnd() : input;
}

function stripTrailingLiteralCaseInsensitive(input: string, suffixLower: string): string {
  if (input.length <= suffixLower.length) {
    return input;
  }
  if (input.slice(-suffixLower.length).toLowerCase() !== suffixLower) {
    return input;
  }
  const before = input.slice(0, -suffixLower.length);
  return /\s$/.test(before) ? before.trimEnd() : input;
}

function extractBracketVersion(entry: string): { rawName: string; version: string } | null {
  if (!entry.endsWith("]")) {
    return null;
  }
  const openIdx = entry.lastIndexOf("[");
  if (openIdx <= 0) {
    return null;
  }
  const before = entry.slice(0, openIdx);
  if (!/\s$/.test(before)) {
    return null;
  }
  const inside = entry.slice(openIdx + 1, -1);
  const versionMatch = /^version\s+(\S.*)$/i.exec(inside);
  if (!versionMatch?.[1]) {
    return null;
  }
  const rawName = before.trimEnd();
  return rawName ? { rawName, version: versionMatch[1].trim() } : null;
}

function extractTrailingParenArch(rawName: string): { name: string; arch?: string } {
  if (!rawName.endsWith(")")) {
    return { name: rawName };
  }
  const openIdx = rawName.lastIndexOf("(");
  if (openIdx <= 0) {
    return { name: rawName };
  }
  const before = rawName.slice(0, openIdx);
  if (!/\s$/.test(before)) {
    return { name: rawName };
  }
  const parenPart = rawName.slice(openIdx);
  const parenMatch = PAREN_ARCH_REGEX.exec(parenPart);
  if (!parenMatch?.[1]) {
    return { name: rawName };
  }
  const baseName = before.trimEnd();
  const normalizedName = parenMatch[2] ? `${baseName} (${parenMatch[2].trim()})` : baseName;
  return { name: normalizedName, arch: parenMatch[1] };
}

function splitLastWhitespaceToken(input: string): { head: string; tail: string } | null {
  let i = input.length - 1;
  while (i >= 0 && !/\s/.test(input[i])) {
    i--;
  }
  if (i <= 0) {
    return null;
  }
  const tail = input.slice(i + 1);
  const head = input.slice(0, i).trimEnd();
  return head && tail ? { head, tail } : null;
}

function extractNameVersion(line: string): { name: string; version: string } | null {
  const rawTrimmed = line.trim();
  if (isKnownNoiseLine(rawTrimmed)) {
    return null;
  }

  const pipeIdx = rawTrimmed.indexOf("|");
  const pipeStripped = (pipeIdx === -1 ? rawTrimmed : rawTrimmed.slice(0, pipeIdx)).trim();
  if (isKnownNoiseLine(pipeStripped)) {
    return null;
  }

  const hasDpkgInstalledPrefix = DPKG_INSTALLED_PREFIX_REGEX.test(pipeStripped);
  let cleanedEntry = pipeStripped.replace(DPKG_INSTALLED_PREFIX_REGEX, "").trim();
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

  if (hasDpkgInstalledPrefix) {
    const dpkgListColumnMatch = DPKG_COLUMN_REGEX.exec(cleanedEntry);
    if (dpkgListColumnMatch?.[1] && dpkgListColumnMatch[3]) {
      return {
        name: appendArchToName(dpkgListColumnMatch[1], dpkgListColumnMatch[2]),
        version: dpkgListColumnMatch[3].trim(),
      };
    }
  }

  const debianParenthesizedMatch = /^([^\s(:]+)(?::([a-z0-9_-]+))?\s*\(([^()]+)\)$/i.exec(cleanedEntry);
  if (debianParenthesizedMatch?.[1] && debianParenthesizedMatch[3]) {
    return {
      name: appendArchToName(debianParenthesizedMatch[1], debianParenthesizedMatch[2]),
      version: debianParenthesizedMatch[3].trim(),
    };
  }

  if (!/\s/.test(cleanedEntry)) {
    const rhelNvraMatch = /^([a-z0-9_.+-]+)-((?:\d+:)?\d[\w.+~^]*-[\w.+~^]+)$/i.exec(cleanedEntry);
    if (rhelNvraMatch?.[1] && rhelNvraMatch[2]) {
      return {
        name: rhelNvraMatch[1],
        version: rhelNvraMatch[2],
      };
    }
    return null;
  }

  let workingEntry = cleanedEntry;

  const trailingSplit = splitLastWhitespaceToken(workingEntry);
  if (trailingSplit) {
    if (INLINE_ARCH_REGEX.test(trailingSplit.tail)) {
      workingEntry = trailingSplit.head;
    } else if (PAREN_ARCH_REGEX.test(trailingSplit.tail)) {
      const parenMatch = PAREN_ARCH_REGEX.exec(trailingSplit.tail);
      if (parenMatch?.[1] && !parenMatch[2]) {
        workingEntry = trailingSplit.head;
      }
    }
  }

  const versionSplit = splitLastWhitespaceToken(workingEntry);
  if (versionSplit && VERSION_TOKEN_REGEX.test(versionSplit.tail)) {
    const rawName = versionSplit.head;
    const colonIdx = rawName.lastIndexOf(":");
    if (colonIdx > 0) {
      const potentialArch = rawName.slice(colonIdx + 1);
      if (/^[a-z0-9_-]+$/i.test(potentialArch)) {
        return {
          name: appendArchToName(rawName.slice(0, colonIdx), potentialArch),
          version: versionSplit.tail,
        };
      }
    }
    return {
      name: rawName,
      version: versionSplit.tail,
    };
  }

  return null;
}

  let workingEntry = cleanedEntry;
  let inlineArch: string | undefined;

  const trailingSplit = splitLastWhitespaceToken(workingEntry);
  if (trailingSplit) {
    if (INLINE_ARCH_REGEX.test(trailingSplit.tail)) {
      inlineArch = trailingSplit.tail;
      workingEntry = trailingSplit.head;
    } else if (PAREN_ARCH_REGEX.test(trailingSplit.tail)) {
      const parenMatch = PAREN_ARCH_REGEX.exec(trailingSplit.tail);
      if (parenMatch?.[1] && !parenMatch[2]) {
        inlineArch = parenMatch[1];
        workingEntry = trailingSplit.head;
      }
    }
  }

  const versionSplit = splitLastWhitespaceToken(workingEntry);
  if (versionSplit && VERSION_TOKEN_REGEX.test(versionSplit.tail)) {
    const rawName = versionSplit.head;
    const colonIdx = rawName.lastIndexOf(":");
    if (colonIdx > 0) {
      const potentialArch = rawName.slice(colonIdx + 1);
      if (/^[a-z0-9_-]+$/i.test(potentialArch)) {
        return {
          name: appendArchToName(rawName.slice(0, colonIdx), potentialArch),
          version: versionSplit.tail,
        };
      }
    }
    return {
      name: appendArchToName(rawName, inlineArch),
      version: versionSplit.tail,
    };
  }

  return null;
}

function isSoftwareInventoryIntro(line: string): boolean {
  return /^\s*here(?:'s| is) the list\b/i.test(line);
}

function formatOutput(
  longString: string,
  system: string,
  pluginId: number,
  currentItems: NessusSoftwareItem[],
): NessusSoftwareItem[] {
  const indices: number[] = [];
  const softwareItems = currentItems;
  if (pluginId === 178102) {
    let index = longString.indexOf("\n - ");
    while (index !== -1) {
      indices.push(index);
      index = longString.indexOf("\n - ", index + 1);
    }
    if (indices.length > 1) {
      const splitDelimiter = /\n - /;
      const splitted = longString.split(splitDelimiter);
      for (const myVal of splitted) {
        const softwareDetails = myVal.split("\n");
        const mySoftware = softwareDetails[0];
        if (mySoftware !== "") {
          const myVersion =
            myVal.split("All Possible Versions")[1]?.split("\n")[0]?.split(":")[1]?.trim() ?? "";
          const printName = `"${mySoftware}"`;
          const printVersion = myVersion ? `"${myVersion}"` : "";
          const theseSystems = addSoftwareSystem(
            printName,
            printVersion,
            pluginId,
            currentItems,
            system,
          );
          if (!theseSystems[1]) {
            const currentSWI: NessusSoftwareItem = {
              name: printName,
              version: printVersion,
              systems: theseSystems[0],
              pluginId,
            };
            softwareItems.push(currentSWI);
          }
        }
      }
    }
  } else if (pluginId === 22869) {
    const splitDelimiter = /\n/;
    const splitted = longString.split(splitDelimiter);
    for (const myVal of splitted) {
      if (isSoftwareInventoryIntro(myVal)) continue;

      const parsed = extractNameVersion(myVal.trim());
      if (parsed) {
        const printName = `"${parsed.name}"`;
        const printVersion = parsed.version ? `"${parsed.version}"` : "";
        const theseSystems = addSoftwareSystem(
          printName,
          printVersion,
          pluginId,
          currentItems,
          system,
        );
        if (!theseSystems[1]) {
          const currentSWI: NessusSoftwareItem = {
            name: printName,
            version: printVersion,
            systems: theseSystems[0],
            pluginId,
          };
          softwareItems.push(currentSWI);
        }
      } else if (!isKnownNoiseLine(myVal)) {
        logger.info({
          service: "Nessus Export: 22869 non compliant output",
          message: `Non empty non compliant output found for plugin 22869: ${myVal}`,
        });
      }
    }
  }

  softwareItems.sort((a, b) => {
    if (a.name < b.name) {
      return -1;
    }
    if (a.name > b.name) {
      return 1;
    }
    return 0;
  });
  return softwareItems;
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

  let ReportedSoftware: NessusSoftwareItem[] = [];

  for (const report of reports) {
    if (!report.NessusReportItems) continue;

    for (const row of report.NessusReportItems) {
      if (!row.NessusPlugin || !row.pluginOutput) {
        continue;
      }

      const pluginId = row.NessusPlugin.pluginId;
      // Other potential pluginIds to be consider commented here: 20811, 22869, 97993, 178102
      if (pluginId !== 22869 && pluginId !== 178102) {
        continue;
      }

      const system = loadedSystems.find((sys) => sys.id === report.SystemId);

      if (!system?.name) {
        continue;
      }

      ReportedSoftware = formatOutput(row.pluginOutput, system.name, pluginId, ReportedSoftware);
    }
  }

  let parentItem: string[] = [];

  for (const sw of ReportedSoftware) {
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

  // Finished SW Export
  return csvContent;
}
