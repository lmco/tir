import { beforeEach, describe, expect, test, vi } from "vitest";
import { isRmfVersion, listRmfVersions } from "../../../server/utils/rmfVersions";

const { documents, revisions } = vi.hoisted(() => ({
  documents: [] as { id: number; title: string; version: string }[],
  revisions: [] as { name: string }[],
}));

vi.mock("../../../db/models", () => ({
  PolicyDocument: { findAll: () => Promise.resolve(documents) },
  ControlRevision: { findAll: () => Promise.resolve(revisions) },
}));

const disaCciReferences = [
  { id: 1, title: "NIST SP 800-53", version: "3" },
  { id: 2, title: "NIST SP 800-53A", version: "1" },
  { id: 3, title: "NIST SP 800-53 Revision 4", version: "4" },
  { id: 4, title: "NIST SP 800-53 Revision 5", version: "5" },
];

beforeEach(() => {
  documents.splice(0, documents.length, ...disaCciReferences);
  revisions.splice(0, revisions.length, { name: "rev3" }, { name: "rev4" }, { name: "rev5" });
});

describe("listRmfVersions", () => {
  test("leaves out 800-53A, which has no control revision", async () => {
    const versions = await listRmfVersions();
    expect(versions.map((version) => version.title)).toEqual([
      "NIST SP 800-53",
      "NIST SP 800-53 Revision 4",
      "NIST SP 800-53 Revision 5",
    ]);
  });

  test("offers nothing before the controls are imported", async () => {
    revisions.length = 0;
    expect(await listRmfVersions()).toEqual([]);
  });
});

describe("isRmfVersion", () => {
  test("accepts a policy document with a control revision", async () => {
    expect(await isRmfVersion(4)).toBe(true);
    expect(await isRmfVersion("4")).toBe(true);
  });

  test("rejects 800-53A, an unknown id and a missing id", async () => {
    expect(await isRmfVersion(2)).toBe(false);
    expect(await isRmfVersion(99)).toBe(false);
    expect(await isRmfVersion(undefined)).toBe(false);
    expect(await isRmfVersion(null)).toBe(false);
    expect(await isRmfVersion("")).toBe(false);
  });
});
