import { describe, expect, test, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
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
  const reportFailure = vi.fn();
  const scope = effectScope();
  const { rollupState, loadRollup } = scope.run(() =>
    useCompanyRollup(
      companyId,
      (id) => new Promise((resolve, reject) => requests.push({ id, resolve, reject })),
      reportFailure,
    ),
  )!;
  return { companyId, requests, rollupState, loadRollup, reportFailure, scope };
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
    const { companyId, requests, rollupState, loadRollup, reportFailure } = setup(1);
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
    expect(reportFailure).not.toHaveBeenCalled();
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

  test("reports every failed attempt once and a retry that succeeds not at all", async () => {
    const { requests, rollupState, loadRollup, reportFailure } = setup(1);
    const down = Object.assign(new Error("down"), { statusCode: 500 });
    const unreachable = new Error("fetch failed");

    loadRollup();
    requests[0]!.reject(down);
    await settled();
    expect(rollupState.value).toMatchObject({ kind: "failed" });
    expect(reportFailure.mock.calls).toEqual([[down]]);

    loadRollup();
    expect(rollupState.value).toEqual({ kind: "loading" });
    requests[1]!.reject(unreachable);
    await settled();
    expect(rollupState.value).toMatchObject({ kind: "failed" });
    expect(reportFailure.mock.calls).toEqual([[down], [unreachable]]);

    loadRollup();
    requests[2]!.resolve(rollupOf(1));
    await settled();
    expect(rollupState.value).toMatchObject({ kind: "loaded" });
    expect(reportFailure).toHaveBeenCalledTimes(2);
  });

  test("does not report a 403", async () => {
    const { requests, rollupState, loadRollup, reportFailure } = setup(1);
    loadRollup();
    requests[0]!.reject(Object.assign(new Error("refused"), { statusCode: 403 }));
    await settled();

    expect(rollupState.value).toEqual({ kind: "noRole" });
    expect(reportFailure).not.toHaveBeenCalled();
  });

  test("does not report a failure that arrives after the page is left", async () => {
    const { requests, loadRollup, reportFailure, scope } = setup(1);
    loadRollup();
    scope.stop();
    requests[0]!.reject(new Error("down"));
    await settled();

    expect(reportFailure).not.toHaveBeenCalled();
  });
});
