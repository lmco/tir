import { describe, expect, test, vi } from "vitest";

vi.mock("../../../db/models", () => ({
  Protocol: { findAll: vi.fn() },
  System: { findAll: vi.fn() },
}));

import { processNessus } from "~/utils/nessus";
import { extractNameVersion } from "../../../server/utils/excelExport/nessusExport";

const host = (name: string, tags: string) =>
  `<ReportHost name="${name}"><HostProperties>${tags}</HostProperties></ReportHost>`;
const credentialed = '<tag name="Credentialed_Scan">true</tag>';
const report = (hosts: string) =>
  `<NessusClientData_v2><Report>${hosts}</Report></NessusClientData_v2>`;

test("handles a single host with only one property", async () => {
  const result = await processNessus(report(host("one", credentialed)), []);
  expect(result.hostArray).toEqual([
    { name: "one", credentialed: "true", arrayPosition: null, systemId: null, systemMatch: false },
  ]);
});

test("handles one property in a multi-host report and still matches hosts with multiple properties", async () => {
  const result = await processNessus(
    report(
      host("one", credentialed) + host("two", credentialed + '<tag name="hostname">two</tag>'),
    ),
    [{ id: 123, hostName: "two" }],
  );
  expect(result.hostArray).toMatchObject([
    { name: "one", credentialed: "true", systemMatch: false },
    { name: "two", credentialed: "true", systemMatch: true, systemId: 123 },
  ]);
});

describe("extractNameVersion", () => {
  test.each([
    // Windows bracketed [version X] entries
    [
      "Mozilla Firefox (x64 en-US)  [version 89.0]  [installed on 2021/06/15]",
      { name: "Mozilla Firefox (x64 en-US)", version: "89.0" },
    ],
    ["Mozilla Maintenance Service  [version 89.0]", { name: "Mozilla Maintenance Service", version: "89.0" }],

    // dpkg -l table rows (drops trailing arch column, preserves explicit name:arch)
    ["ii  bash  5.2.15-2  amd64  GNU Bourne Again SHell", { name: "bash", version: "5.2.15-2" }],
    ["ii  gzip  1.12-1  armhf  GNU compression utilities", { name: "gzip", version: "1.12-1" }],
    ["ii  libc6:i386  2.36-9  i386  GNU C Library", { name: "libc6:i386", version: "2.36-9" }],
    [
      "ii  info:amd64  6.8-4build1  amd64  Standalone GNU Info documentation browser",
      { name: "info:amd64", version: "6.8-4build1" },
    ],

    // Parenthesized Debian/Ubuntu entries
    ["bash (5.2.15-2+b7)", { name: "bash", version: "5.2.15-2+b7" }],
    ["info:amd64 (6.8-4build1)", { name: "info:amd64", version: "6.8-4build1" }],

    // Single-token RPM NVRA (preserves dist-release tags, epochs, and carets)
    ["openssl-1.1.1k-9.el8_7.x86_64", { name: "openssl", version: "1.1.1k-9.el8_7.x86_64" }],
    ["openssl-1.1.1k-9.el8_8.x86_64", { name: "openssl", version: "1.1.1k-9.el8_8.x86_64" }],
    ["openssl-libs-1:3.0.7-27.el9_2.x86_64", { name: "openssl-libs", version: "1:3.0.7-27.el9_2.x86_64" }],
    ["foo-1.2^git-1.el9.x86_64|extra-column", { name: "foo", version: "1.2^git-1.el9.x86_64" }],

    // Whitespace / tab-separated entries (dpkg-query -W and Windows titles)
    ["adduser\t3.112ubuntu1", { name: "adduser", version: "3.112ubuntu1" }],
    ["libc6:armel\t2.36-9+deb12u4", { name: "libc6:armel", version: "2.36-9+deb12u4" }],
    ["pkg 1.0 amd64", { name: "pkg", version: "1.0" }],
    ["7-Zip 24.09 64-bit", { name: "7-Zip", version: "24.09" }],
    ["7-Zip 24.09 (64-bit)", { name: "7-Zip", version: "24.09" }],
    [
      "Microsoft Edge WebView2 Runtime 123.0.0.0",
      { name: "Microsoft Edge WebView2 Runtime", version: "123.0.0.0" },
    ],
    ["Microsoft SQL Server 2019 15.0.2000.5", { name: "Microsoft SQL Server 2019", version: "15.0.2000.5" }],
    ["In Sync Client 1.5.2 [installed on 2024/01/10]", { name: "In Sync Client", version: "1.5.2" }],
    ["Unifi Controller 8.1.113", { name: "Unifi Controller", version: "8.1.113" }],

    // Filtered noise, non-installed dpkg status codes, and versionless entries -> null
    ["Desired=Unknown/Install/Remove/Purge/Hold", null],
    ["||/ Name           Version      Architecture Description", null],
    ["+++-==============-============-============-=================================", null],
    ["rc  ufw  0.36.2-6  all  program for managing a Netfilter firewall", null],
    ["un  apache2  <none>  <none>  (no description available)", null],
    ["info: No packages were enumerated", null],
    ["* Note: Partial scan results", null],
    ["gpg-pubkey-fd431d51-4ae0493b", null],
    ["Update for Microsoft Office 2016 (KB4011035) 64-Bit Edition", null],
    ["", null],
  ])("parses %j -> %j", (input, expected) => {
    expect(extractNameVersion(input)).toEqual(expected);
  });

  test.each([
    `kernel-3.10.0-1160${".el7".repeat(16000)}!`,
    `x [version${" ".repeat(20000)}${"a".repeat(20000)}!`,
    `x [installed${" ".repeat(20000)}${"a".repeat(20000)}!`,
  ])("handles adversarial long input in linear time", (adversarialInput) => {
    const start = performance.now();
    const result = extractNameVersion(adversarialInput);
    const elapsedMs = performance.now() - start;

    expect(result).toBeNull();
    expect(elapsedMs).toBeLessThan(50);
  });
});