// Rows of Nessus plugin 22869: Debian "ii  name  version  arch" lines and RPM
// "name-version-release.arch|epoch" lines, where epoch is "(none)" or a number.
export function linuxPackage(myVal: string): [string, string, string] | null {
  const line = myVal.trim();
  const debian = /^(?:ii|hi)\s+(\S+)\s+(\S+)/.exec(line);
  if (debian) return [line, debian[1], debian[2]];
  if (!line.includes("|")) return null;
  const [nameVersion, epoch] = line.split("|").map((part) => part.trim());
  const rpm = /^(\S+)-(\d[^-]*-[^-]+)$/.exec(nameVersion.split(/\s+/)[0]);
  if (!rpm) return null;
  const version = /^[1-9]\d*$/.test(epoch) ? `${epoch}:${rpm[2]}` : rpm[2];
  return [line, rpm[1], version];
}
