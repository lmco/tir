export function linuxPackage(myVal: string) {
  const line = myVal.trim();
  const debian = /^(?:ii|hi)\s+(\S+)\s+(\S+)/.exec(line);
  const rpm = line.includes("|") && /^(\S+)-(\d[^-]*-[^-]+)$/.exec(line.split("|")[0].trim().split(/\s+/)[0]);
  return debian || rpm || null;
}
