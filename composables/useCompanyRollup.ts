import { onScopeDispose, ref, watch, type Ref } from "vue";
import type { CompanyRollup } from "~/types/boundarySummary";
import { fetchRollupState, type RollupState } from "~/utils/companyRollupView";
import { latestRequest } from "~/utils/latestRequest";

export function useCompanyRollup(
  companyId: Ref<number | null>,
  request: (id: number) => Promise<CompanyRollup>,
  reportFailure: (error: unknown) => void,
) {
  const pendingState = (): RollupState => ({
    kind: companyId.value === null ? "hidden" : "loading",
  });
  const rollupState = ref<RollupState>(pendingState());
  const runLatest = latestRequest();

  async function loadRollup() {
    const id = companyId.value;
    const pending = pendingState();
    rollupState.value = pending;
    const result = await runLatest(() =>
      id === null ? Promise.resolve(pending) : fetchRollupState(() => request(id)),
    );
    if (result.kind === "superseded") return;
    rollupState.value = result.value;
    if (result.value.kind === "failed") reportFailure(result.value.error);
  }

  watch(companyId, loadRollup);
  onScopeDispose(() => runLatest(() => Promise.resolve()));

  return { rollupState, loadRollup };
}
