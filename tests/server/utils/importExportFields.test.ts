import { expect, test } from "vitest";
import { parseStringPromise } from "xml2js";
import { asList, cleanXml, readSeverity } from "../../../lib/checklistFields";
import { linuxPackage } from "../../../lib/linuxPackage";

test("single-rule checklists and repeated elements use the same iteration path", async () => {
  const { STIG } = await parseStringPromise("<STIG><VULN><STIG_DATA>one</STIG_DATA></VULN></STIG>", {
    explicitArray: false,
  });
  expect(asList<any>(STIG.VULN).flatMap((rule) => asList(rule.STIG_DATA))).toEqual(["one"]);
  expect(asList([1, 2])).toEqual([1, 2]);
  expect(asList(undefined)).toEqual([]);
});

test("XML 1.0 preserves Unicode and whitespace but removes forbidden characters", async () => {
  const xml = cleanXml("<r>\u0000\u0007\u000B\u001F\uD800\uFFFF🌊\n\t&amp;</r>");
  expect((await parseStringPromise(xml)).r).toBe("🌊\n\t&");
});

test("CKLB severity and justification are read together", () => {
  const severity = { severity: "high", reason: "reviewed" };
  expect(readSeverity({ severity })).toEqual(severity);
  expect(readSeverity({})).toEqual({ severity: null, reason: null });
});

test("Linux software rows keep package versions separate from metadata", () => {
  expect(linuxPackage("ii  adduser  3.112ubuntu1  all")?.slice(1)).toEqual(["adduser", "3.112ubuntu1"]);
  expect(linuxPackage("hi  linux-image-generic  6.8.0-45.45  amd64")?.slice(1)).toEqual([
    "linux-image-generic",
    "6.8.0-45.45",
  ]);
  expect(linuxPackage("rc  old-package  1.0-1  amd64")).toBeNull();
  expect(linuxPackage("test-app-1.2-3|vendor")?.slice(1)).toEqual(["test-app", "1.2-3"]);
  expect(linuxPackage("java-11-openjdk-11.0.20.0.8-3.el9.x86_64|vendor")?.slice(1)).toEqual([
    "java-11-openjdk",
    "11.0.20.0.8-3.el9.x86_64",
  ]);
  expect(linuxPackage("header|vendor")).toBeNull();
  expect(linuxPackage("NetworkManager-0.7.0-10.el5_5.2|1")?.slice(1)).toEqual(["NetworkManager", "1:0.7.0-10.el5_5.2"]);
  expect(linuxPackage("bash-4.4.20-4.el8_6|(none)")?.slice(1)).toEqual(["bash", "4.4.20-4.el8_6"]);
  expect(linuxPackage("bash-4.4.20-4.el8_6|0")?.slice(1)).toEqual(["bash", "4.4.20-4.el8_6"]);
  expect(linuxPackage("gpg-pubkey-e8562897-459f07a4|(none)")?.slice(1)).toEqual(["gpg-pubkey", "e8562897-459f07a4"]);
});
