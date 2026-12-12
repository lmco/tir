import { describe, expect, test, vi } from "vitest";

vi.mock("../../../db/models", () => ({
  Protocol: { findAll: vi.fn() },
  System: { findAll: vi.fn() },
}));

import { System } from "../../../db/models";
import { processNessus } from "~/utils/nessus";
import { extractNameVersion, generateNessusSW } from "../../../server/utils/excelExport/nessusExport";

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
    [
      "Mozilla Firefox (x64 en-US)  [version 89.0]  [installed on 2021/06/15]",
      { name: "Mozilla Firefox (x64 en-US)", version: "89.0" },
    ],
    [
      "Mozilla Maintenance Service  [version 89.0]",
      { name: "Mozilla Maintenance Service", version: "89.0" },
    ],
    [
      "Mozilla Maintenance Service",
      { name: "Mozilla Maintenance Service", version: "" },
    ],
    [
      "ii  adduser  3.112ubuntu1  all  add and remove users and groups",
      { name: "adduser", version: "3.112ubuntu1" },
    ],
    [
      "ii  adduser  3.112  add and remove users",
      { name: "adduser", version: "3.112" },
    ],
    [
      "ii  bash  5.2.15-2  amd64  GNU Bourne Again SHell",
      { name: "bash", version: "5.2.15-2" },
    ],
    [
      "ii  gzip  1.12-1  armhf  GNU compression utilities",
      { name: "gzip", version: "1.12-1" },
    ],
    [
      "ii  info  6.8-4build1  amd64  Standalone GNU Info documentation browser",
      { name: "info", version: "6.8-4build1" },
    ],
    [
      "ii  libc6:i386  2.36-9  i386  GNU C Library",
      { name: "libc6:i386", version: "2.36-9" },
    ],
    [
      "ii  ii  1.0-1  amd64  Some description",
      { name: "ii", version: "1.0-1" },
    ],
    ["ii\t1.0-1", { name: "ii", version: "1.0-1" }],
    [
      "ri  vim  2:9.0.1378-2  amd64  Vi IMproved - enhanced vi editor",
      { name: "vim", version: "2:9.0.1378-2" },
    ],
    [
      "pi  nano  7.2-1  amd64  small, friendly text editor",
      { name: "nano", version: "7.2-1" },
    ],
    ["vim\t2:9.0.1378-2", { name: "vim", version: "2:9.0.1378-2" }],
    ["bash (5.2.15-2+b7)", { name: "bash", version: "5.2.15-2+b7" }],
    ["info:amd64 (6.8-4build1)", { name: "info:amd64", version: "6.8-4build1" }],
    ["openssl-1.1.1k-9.el8_7.x86_64", { name: "openssl", version: "1.1.1k-9.el8_7.x86_64" }],
    ["openssl-1.1.1k-9.el8_8.x86_64", { name: "openssl", version: "1.1.1k-9.el8_8.x86_64" }],
    [
      "openssl-libs-1:3.0.7-27.el9_2.x86_64",
      { name: "openssl-libs", version: "1:3.0.7-27.el9_2.x86_64" },
    ],
    ["lshw-B.02.18-12.el7|(none)", { name: "lshw", version: "B.02.18-12.el7" }],
    ["foo-1.2^git-1.el9.x86_64|extra-column", { name: "foo", version: "1.2^git-1.el9.x86_64" }],
    [
      "openssl-1.1.1k-9.el8_7.x86_64  Secure Sockets Layer toolkit|extra",
      { name: "openssl", version: "1.1.1k-9.el8_7.x86_64" },
    ],
    ["gpg-pubkey-fd431d51-4ae0493b", { name: "gpg-pubkey", version: "fd431d51-4ae0493b" }],
    ["adduser\t3.112ubuntu1", { name: "adduser", version: "3.112ubuntu1" }],
    ["libc6:armel\t2.36-9+deb12u4", { name: "libc6:armel", version: "2.36-9+deb12u4" }],
    ["pkg 1.0 amd64", { name: "pkg", version: "1.0" }],
    [
      "7-Zip 23.01 (x64) [installed on 2024/03/15]",
      { name: "7-Zip", version: "23.01" },
    ],
    [
      "Adobe Acrobat (64-bit) 24.001.20643",
      { name: "Adobe Acrobat (64-bit)", version: "24.001.20643" },
    ],
    [
      "CrowdStrike Windows Sensor 7.12.18207.0 [installed on 2024/05/02]",
      { name: "CrowdStrike Windows Sensor", version: "7.12.18207.0" },
    ],
    [
      "Docker Desktop 4.29.0 (145265)",
      { name: "Docker Desktop", version: "4.29.0 (145265)" },
    ],
    [
      "Google Chrome 124.0.6367.91 [installed on 2024/04/25]",
      { name: "Google Chrome", version: "124.0.6367.91" },
    ],
    [
      "Microsoft .NET Runtime - 8.0.4 (x64) 8.0.4.33517",
      { name: "Microsoft .NET Runtime - 8.0.4 (x64)", version: "8.0.4.33517" },
    ],
    [
      "Microsoft Edge 124.0.2478.51",
      { name: "Microsoft Edge", version: "124.0.2478.51" },
    ],
    [
      "Microsoft Edge WebView2 Runtime 124.0.2478.51",
      { name: "Microsoft Edge WebView2 Runtime", version: "124.0.2478.51" },
    ],
    [
      "Microsoft Office Professional Plus 2019 - en-us 16.0.10409.20028",
      { name: "Microsoft Office Professional Plus 2019 - en-us", version: "16.0.10409.20028" },
    ],
    [
      "Microsoft OneDrive 24.070.0407.0003",
      { name: "Microsoft OneDrive", version: "24.070.0407.0003" },
    ],
    [
      "Microsoft Update Health Tools 5.72.0.0",
      { name: "Microsoft Update Health Tools", version: "5.72.0.0" },
    ],
    [
      "Microsoft Visual C++ 2015-2022 Redistributable (x64) - 14.38.33135 14.38.33135.0",
      {
        name: "Microsoft Visual C++ 2015-2022 Redistributable (x64) - 14.38.33135",
        version: "14.38.33135.0",
      },
    ],
    [
      "Microsoft Visual C++ 2019 X64 Minimum Runtime - 14.28.29913 14.28.29913",
      {
        name: "Microsoft Visual C++ 2019 X64 Minimum Runtime - 14.28.29913",
        version: "14.28.29913",
      },
    ],
    [
      "Microsoft Office Professional Plus 2016",
      { name: "Microsoft Office Professional Plus 2016", version: "" },
    ],
    ["Desired=Unknown/Install/Remove/Purge/Hold", null],
    ["||/ Name           Version      Architecture Description", null],
    ["+++-==============-============-============-=================================", null],
    ["Total packages: 512", null],
    ["rc  ufw  0.36.2-6  all  program for managing a Netfilter firewall", null],
    ["un  apache2  <none>  <none>  (no description available)", null],
    [
      "iU  libssl3  3.0.11-1~deb12u2  amd64  Secure Sockets Layer toolkit - shared libraries 3",
      null,
    ],
    [
      "iF  openssh-server  1:9.2p1-2  amd64  secure shell (SSH) server, step 2",
      null,
    ],
    ["info: No packages were enumerated", null],
    ["* Note: Partial scan results", null],
    [
      "Notepad++ (64-bit)",
      { name: "Notepad++ (64-bit)", version: "" },
    ],
    [
      "Notepad++ (64-bit x64)",
      { name: "Notepad++ (64-bit x64)", version: "" },
    ],
    [
      "Update for Microsoft Office 2016 (KB4011035) 64-Bit Edition",
      { name: "Update for Microsoft Office 2016 (KB4011035) 64-Bit Edition", version: "" },
    ],
    ["", null],
  ])("parses %j -> %j", (input, expected) => {
    expect(extractNameVersion(input)).toEqual(expected);
  });

  test.each([
    `kernel-3.10.0-1160${".el7".repeat(16000)}!`,
    `x [version${" ".repeat(20000)}${"a".repeat(20000)}!`,
    `x [installed${" ".repeat(20000)}${"a".repeat(20000)}!`,
  ])("terminates cleanly on adversarial long input", (adversarialInput) => {
    expect(extractNameVersion(adversarialInput)).toBeNull();
  });
});

describe("generateNessusSW", () => {
  test("normalizes Debian formats across hosts and links :arch child components", async () => {
    vi.spyOn(System, "findAll").mockResolvedValue([
      { id: 1, name: "deb-01" },
      { id: 2, name: "deb-02" },
    ] as any);

    const reports = [
      {
        SystemId: 1,
        NessusReportItems: [
          {
            pluginOutput: [
              "ii  bash  5.2.15-2  amd64  GNU Bourne Again SHell",
              "ii  libc6:i386  2.36-9  i386  GNU C Library: Shared libraries",
              "ii  libc6-dev:i386  2.36-9  i386  GNU C Library: Development Libraries",
            ].join("\n"),
            NessusPlugin: { pluginId: 22869 },
          },
        ],
      },
      {
        SystemId: 2,
        NessusReportItems: [
          {
            pluginOutput: ["bash  5.2.15-2  amd64", "libc6:i386 (2.36-9)"].join("\n"),
            NessusPlugin: { pluginId: 22869 },
          },
        ],
      },
    ] as any;

    const rows = await generateNessusSW(10, reports);

    expect(rows).toEqual([
      ["Name", "Version", "Systems", "Plugin ID", "Component", "System Count"],
      ['"bash"', '"5.2.15-2"', '"deb-01, deb-02"', "22869", "false", "2"],
      ['"libc6:i386"', '"2.36-9"', '"deb-01, deb-02"', "22869", "false", "2"],
      ['"libc6-dev:i386"', '"2.36-9"', '"deb-01"', "22869", "true", "1"],
    ]);
  });
});