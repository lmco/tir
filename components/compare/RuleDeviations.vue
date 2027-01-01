<template>
  <div class="rounded-md bg-gray-50 p-4 text-sm text-gray-800 dark:bg-gray-900/40 dark:text-gray-200">
    <p v-if="loading" role="status">Loading the rules...</p>

    <div v-else-if="problem" role="alert">
      <p class="font-medium">The rules could not be loaded</p>
      <p class="mt-1 text-gray-700 dark:text-gray-300">{{ problem }}</p>
      <button
        type="button"
        class="mt-3 rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-indigo-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2"
        @click="load"
      >
        Try again
      </button>
    </div>

    <template v-else-if="result && open">
      <p v-if="result.deviations.length === 0">
        No deviations. Every rule compared under this STIG has the same status and override state on both sides.
        <template v-if="countsDiffer">
          The counts can still differ: a rule may have a result on one side only, or the two sides may count a shared
          rule under different STIGs.
        </template>
      </p>
      <CompareCappedRules
        v-else
        v-slot="{ rules, row }"
        :rules="worstFirst(result.deviations)"
        :label="`rule deviations for ${title}`"
      >
        <table
          :aria-label="`Rule deviations for ${title}`"
          class="min-w-full divide-y divide-gray-300 dark:divide-gray-700"
        >
          <thead>
            <tr>
              <th scope="col" class="py-2 pr-3 text-left font-semibold">Rule</th>
              <th scope="col" class="px-3 py-2 text-left font-semibold">Severity</th>
              <th v-for="side in sides" :key="side.key" scope="col" class="px-3 py-2 text-left font-semibold">
                <span class="block text-xs font-normal text-gray-500 dark:text-gray-400">{{ side.label }}</span>
                {{ side.name }}
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-200 dark:divide-gray-700">
            <tr v-for="(rule, index) in rules" :key="rule.ruleId" v-bind="row(index)">
              <th scope="row" class="max-w-md py-2 pr-3 text-left align-top font-normal">
                <CompareRuleHeading :rule="rule" />
                <span v-if="rule.groupMatch" class="mt-1 block text-xs text-gray-600 dark:text-gray-400">
                  Matched by group id. The target has {{ rule.groupMatch.ruleId
                  }}<template v-if="hasRetitledMatch(rule)">: {{ rule.groupMatch.title }}</template>
                </span>
              </th>
              <td class="whitespace-nowrap px-3 py-2 align-top">{{ severityLabel(rule.severity) }}</td>
              <td v-for="side in sides" :key="side.key" class="px-3 py-2 align-top">
                <CompareRuleResult
                  :result="rule[side.key]"
                  :to="ruleInBoundaryView(side.id, side.stigId, ruleIdOn(rule, side.key))"
                  :group-id="rule.groupId"
                  :boundary-name="side.name"
                  :view-name="viewName"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </CompareCappedRules>

      <p v-if="result.groupMatches" class="mt-3 text-xs text-gray-600 dark:text-gray-400">
        {{ result.groupMatches }} {{ result.groupMatches === 1 ? "rule" : "rules" }} matched by group id, because the
        rule id changed between the releases.
      </p>

      <template v-for="side in sides" :key="side.key">
        <CompareUnmatchedRules
          v-if="side.unmatched.length"
          :rules="side.unmatched"
          :side="side.label"
          :boundary="{ id: side.id, name: side.name }"
          :stig-id="side.stigId"
          :view-name="viewName"
        />
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { useAlertsStore } from "~/stores/AlertsStore";
import type { ComparedRule, StigRuleDeviations } from "~/types/boundaryCompare";
import { differingStatuses, hasRetitledMatch, ruleInBoundaryView, severityLabel } from "~/utils/comparePage";
import { worstFirst } from "~/utils/ruleList";

type ComparedSide = { id: number; name: string };

const props = defineProps<{
  reference: ComparedSide;
  target: ComparedSide;
  stigId: number;
  title: string;
  boundaryTerm: string;
  open: boolean;
}>();

const alertsStore = useAlertsStore();
const viewName = computed(() => `${props.boundaryTerm.toLowerCase()} view`);

const result = ref<StigRuleDeviations | null>(null);
const problem = ref<string | null>(null);
const loading = ref(true);

const sides = computed(() => {
  const { reference, target, onlyReference, onlyTarget } = result.value!;
  return [
    { key: "reference", label: "Reference", ...props.reference, stigId: reference.id, unmatched: onlyReference },
    { key: "target", label: "Target", ...props.target, stigId: target.id, unmatched: onlyTarget },
  ] as const;
});

const countsDiffer = computed(() => {
  const { reference, target, onlyReference, onlyTarget } = result.value!;
  const sameRules = onlyReference.length === 0 && onlyTarget.length === 0;
  return sameRules && differingStatuses({ reference, target }).length > 0;
});

const ruleIdOn = (rule: ComparedRule, side: "reference" | "target") =>
  side === "target" && rule.groupMatch ? rule.groupMatch.ruleId : rule.ruleId;

let latestRequest = 0;
async function load() {
  const request = ++latestRequest;
  result.value = null;
  problem.value = null;
  loading.value = true;
  try {
    const answer = await $fetch<StigRuleDeviations>(
      `/api/boundaries/${props.reference.id}/compare/${props.target.id}/stigs/${props.stigId}/deviations`,
    );
    if (request === latestRequest) result.value = answer;
  } catch (error) {
    if (request !== latestRequest) return;
    problem.value = messageOf(error);
    alertsStore.reportError("Could not load the rule deviations", error);
  } finally {
    if (request === latestRequest) loading.value = false;
  }
}

function messageOf(error: unknown) {
  const failure = error as { statusMessage?: string; data?: { data?: { message?: string }; statusMessage?: string } };
  return failure.data?.data?.message ?? failure.data?.statusMessage ?? failure.statusMessage ?? "The request failed.";
}

onMounted(() => {
  watch([() => props.reference.id, () => props.target.id, () => props.stigId], load, { immediate: true });
});
onUnmounted(() => latestRequest++);
</script>
