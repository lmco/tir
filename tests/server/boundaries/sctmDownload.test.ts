import { afterEach, beforeEach, expect, test, vi } from "vitest";

const { boundaryFindByPk, revisionFindOne, generateEMass, generateSctm, generateSca } = vi.hoisted(
  () => ({
    boundaryFindByPk: vi.fn(),
    revisionFindOne: vi.fn(),
    generateEMass: vi.fn(),
    generateSctm: vi.fn(),
    generateSca: vi.fn(),
  }),
);
vi.mock("~/db/models", () => ({
  Boundary: { findByPk: boundaryFindByPk },
  ControlRevision: { findOne: revisionFindOne },
  PolicyDocument: {},
}));
vi.mock("~/server/utils/excelExport/eMassExport", () => ({ generateEMass }));
vi.mock("~/server/utils/excelExport/sctmExport", () => ({ generateSctm }));
vi.mock("~/server/utils/excelExport/scaExport", () => ({
  generateSecurityControlAssessment: generateSca,
}));

const workbook = { xlsx: { writeBuffer: () => Promise.resolve(Buffer.from("xlsx")) } };

beforeEach(() => {
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("getQuery", (event: { query: unknown }) => event.query);
  vi.stubGlobal("userCheck", () => Promise.resolve({ BoundaryRoleId: 1, user: { id: 42 } }));
  vi.stubGlobal("setResponseHeader", vi.fn());
  vi.stubGlobal("logger", { info: vi.fn() });
  vi.stubGlobal("createError", (error: { statusMessage: string }) =>
    Object.assign(new Error(error.statusMessage), error),
  );
  for (const generate of [generateEMass, generateSctm, generateSca]) {
    generate.mockResolvedValue(workbook);
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const download = async (filterValue: string) => {
  const { default: handler } = await import("~/server/api/boundaries/sctmDownload.get");
  return handler({ query: { filterValue, BoundaryId: "2" } } as never);
};

test.each(["sctm", "sca", "eMASS"])(
  "%s export answers 422 when the boundary's control revision is missing",
  async (filterValue) => {
    boundaryFindByPk.mockResolvedValue({ name: "B", PolicyDocument: { version: 1 } });
    revisionFindOne.mockResolvedValue(null);

    await expect(download(filterValue)).rejects.toMatchObject({
      statusCode: 422,
      statusMessage: "Control Revision rev1 not found.",
    });
    expect(revisionFindOne).toHaveBeenCalledWith({ where: { name: "rev1" } });
    expect(generateEMass).not.toHaveBeenCalled();
    expect(generateSctm).not.toHaveBeenCalled();
    expect(generateSca).not.toHaveBeenCalled();
  },
);

test("answers 422 when the boundary has no policy document", async () => {
  boundaryFindByPk.mockResolvedValue({ name: "B", PolicyDocument: null });

  await expect(download("sctm")).rejects.toMatchObject({
    statusCode: 422,
    statusMessage: "A policy document is required to generate the SCTM.",
  });
  expect(generateSctm).not.toHaveBeenCalled();
});

test("exports when the control revision exists", async () => {
  boundaryFindByPk.mockResolvedValue({ name: "B", PolicyDocument: { version: 5 } });
  revisionFindOne.mockResolvedValue({ id: 9, name: "rev5" });

  const buffer = await download("sctm");

  expect(generateSctm).toHaveBeenCalledWith(2, 42);
  expect(buffer.toString()).toBe("xlsx");
});
