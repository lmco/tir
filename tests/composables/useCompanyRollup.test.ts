import { describe, expect, test } from "vitest";
import { nextTick, ref } from "vue";
import { useCompanyRollup } from "~/composables/useCompanyRollup";
import type { CompanyRollup } from "~/types/boundarySummary";

const rollupOf = (id: number) =>
  ({ company: { id }, boundaries: [], childCompanies: [], coverage: id }) as never;
const settled = () => new Promise((resolve) => setTimeout(resolve));

function setup(initial: number | null) {
  const companyId = ref(initial);
  const requests: {
    id: number;
    resolve: (rollup: CompanyRollup) => void;
    reject: (error: unknown) => void;
  }[] = [];
  const { rollupState, loadRollup } = useCompanyRollup(
    companyId,
    (id) => new Promise((resolve, reject) => requests.push({ id, resolve, reject })),
  );
  return { companyId, requests, rollupState, loadRollup };
}

describe("useCompanyRollup", () => {
  test("waits for the first load and then shows the company's rollup", async () => {
    const { requests, rollupState, loadRollup } = setup(1);
    expect(rollupState.value).toEqual({ kind: "loading" });
    expect(requests).toHaveLength(0);

    loadRollup();
    requests[0]!.resolve(rollupOf(1));
    await settled();

    expect(rollupState.value).toMatchObject({ kind: "loaded", rollup: { coverage: 1 } });
  });

  test("drops the response and the failure of a company left behind", async () => {
    const { companyId, requests, rollupState, loadRollup } = setup(1);
    loadRollup();
    companyId.value = 2;
    await nextTick();
    companyId.value = 3;
    await nextTick();
    expect(requests.map(({ id }) => id)).toEqual([1, 2, 3]);

    requests[0]!.resolve(rollupOf(1));
    requests[1]!.reject(new Error("down"));
    await settled();
    expect(rollupState.value).toEqual({ kind: "loading" });

    requests[2]!.resolve(rollupOf(3));
    await settled();
    expect(rollupState.value).toMatchObject({ kind: "loaded", rollup: { coverage: 3 } });
  });

  test("stays hidden at the top level when a late response arrives", async () => {
    const { companyId, requests, rollupState, loadRollup } = setup(1);
    loadRollup();
    companyId.value = null;
    await nextTick();
    requests[0]!.resolve(rollupOf(1));
    await settled();

    expect(rollupState.value).toEqual({ kind: "hidden" });
    expect(requests).toHaveLength(1);
  });

  test("a retry after a failure asks again", async () => {
    const { requests, rollupState, loadRollup } = setup(1);
    loadRollup();
    requests[0]!.reject(Object.assign(new Error("down"), { statusCode: 500 }));
    await settled();
    expect(rollupState.value).toEqual({ kind: "failed" });

    loadRollup();
    expect(rollupState.value).toEqual({ kind: "loading" });
    requests[1]!.resolve(rollupOf(1));
    await settled();
    expect(rollupState.value).toMatchObject({ kind: "loaded" });
  });
});
