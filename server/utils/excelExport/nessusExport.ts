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
  /^(?:rc|un|pn|in)\s+/i,
  /^(?:\*\s*)?(?:note|warning|error|info)\s*:/i,
];

const INLINE_ARCH_PATTERN = "amd64|arm64|armhf|armel|i386|all|s390x|ppc64el|riscv64|x64|x86|32-bit|64-bit";
const DPKG_COLUMN_REGEX = /^([a-z0-9.+-]+)(?::([a-z0-9_-]+))?\s+(\S+)\s+([a-z0-9_-]+)\s+\S/i;
const SPACE_VERSION_REGEX = new RegExp(
  `^(.*\\S)\\s+(v?\\d\\S*)(?:\\s+(${INLINE_ARCH_PATTERN})|\\s+\\((${INLINE_ARCH_PATTERN})\\))?$`,
  "i"
);
const BRACKET_PAREN_ARCH_REGEX = new RegExp(
  `^(.*\\S)\\s+\\((${INLINE_ARCH_PATTERN})(?:\\s+([^()]+))?\\)$`,
  "i"
);

function appendArchToName(name: string, arch?: string): string {
  const cleanName = name.trim();
  const cleanArch = arch?.trim().replace(/^:/, "");
  return cleanArch ? `${cleanName}:${cleanArch}` : cleanName;
}

function extractNameVersion(line: string): { name: string; version: string | null } | null {
  const rawTrimmed = line.trim();
  if (!rawTrimmed || NESSUS_NOISE_PATTERNS.some((pattern) => pattern.test(rawTrimmed))) {
    return null;
  }

  const cleanedEntry = rawTrimmed
    .split("|", 1)[0]
    ?.trim()
    .replace(/^(?:ii|hi|ai)\s+/, "")
    .replace(/\s+install\s+ok\s+installed$/i, "")
    .replace(/\s+\[installed[^\]]*\]$/i, "")
    .replace(/\s+\(installed\)$/i, "")
    .trim();

  if (!cleanedEntry || NESSUS_NOISE_PATTERNS.some((pattern) => pattern.test(cleanedEntry))) {
    return null;
  }

  const bracketVersionMatch = /^(.*\S)\s+\[version\s+([^\]]+)\]$/i.exec(cleanedEntry);
  if (bracketVersionMatch?.[1] && bracketVersionMatch[2]) {
    let rawName = bracketVersionMatch[1].trim();
    let inlineArch: string | undefined;

    const trailingParenArchMatch = BRACKET_PAREN_ARCH_REGEX.exec(rawName);
    if (trailingParenArchMatch?.[1] && trailingParenArchMatch[2]) {
      inlineArch = trailingParenArchMatch[2];
      rawName = trailingParenArchMatch[3]
        ? `${trailingParenArchMatch[1].trim()} (${trailingParenArchMatch[3].trim()})`
        : trailingParenArchMatch[1].trim();
    }

    return {
      name: appendArchToName(rawName, inlineArch),
      version: bracketVersionMatch[2].trim(),
    };
  }

  const dpkgListColumnMatch = DPKG_COLUMN_REGEX.exec(cleanedEntry);
  if (dpkgListColumnMatch?.[1] && dpkgListColumnMatch[3]) {
    return {
      name: appendArchToName(dpkgListColumnMatch[1], dpkgListColumnMatch[2] ?? dpkgListColumnMatch[4]),
      version: dpkgListColumnMatch[3].trim(),
    };
  }

  const debianParenthesizedMatch = /^([^\s(:]+)(?::([a-z0-9_-]+))?\s*\(([^()]+)\)$/i.exec(cleanedEntry);
  if (debianParenthesizedMatch?.[1] && debianParenthesizedMatch[3]) {
    return {
      name: appendArchToName(debianParenthesizedMatch[1], debianParenthesizedMatch[2]),
      version: debianParenthesizedMatch[3].trim(),
    };
  }

  if (!/\s/.test(cleanedEntry)) {
    const rhelNvraMatch = /^([a-z0-9_.+-]+)-((?:\d+:)?\d[\w.+~]*-[\w.+~]+)$/i.exec(cleanedEntry);
    if (rhelNvraMatch?.[1] && rhelNvraMatch[2]) {
      return {
        name: rhelNvraMatch[1],
        version: rhelNvraMatch[2],
      };
    }
    return {
      name: cleanedEntry,
      version: null,
    };
  }

  const spaceVersionMatch = SPACE_VERSION_REGEX.exec(cleanedEntry);
  if (spaceVersionMatch?.[1] && spaceVersionMatch[2]) {
    const rawName = spaceVersionMatch[1];
    const inlineArch = spaceVersionMatch[3] ?? spaceVersionMatch[4];
    const nameArchMatch = /^(.+?):([a-z0-9_-]+)$/i.exec(rawName);
    if (nameArchMatch?.[1] && nameArchMatch[2]) {
      return {
        name: appendArchToName(nameArchMatch[1], nameArchMatch[2]),
        version: spaceVersionMatch[2].trim(),
      };
    }
    return {
      name: appendArchToName(rawName, inlineArch),
      version: spaceVersionMatch[2].trim(),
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
          const myVersion = myVal
            .split("All Possible Versions")[1]
            .split("\n")[0]
            .split(":")[1]
            .trim();
          const printName = '"' + mySoftware + '"';
          const printVersion = '"' + myVersion + '"';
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
        const printName = '"' + parsed.name + '"';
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
      } else if (myVal.trim() !== "") {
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
