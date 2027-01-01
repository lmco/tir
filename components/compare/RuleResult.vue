<template>
  <div class="flex flex-col items-start gap-y-1">
    <CompareStatusBadge :status="result.status" />
    <span
      v-for="label in overrideLabels(result)"
      :key="label"
      class="rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700 ring-1 ring-inset ring-indigo-600/20 dark:bg-indigo-500/10 dark:text-indigo-300 dark:ring-indigo-400/30"
    >
      {{ label }}
    </span>
    <NuxtLink
      :to="to"
      class="whitespace-nowrap rounded text-xs font-medium text-indigo-600 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-indigo-400"
      @click="prepareBoundaryView"
    >
      Open<span class="sr-only">{{ ` ${groupId} of ${boundaryName}` }}</span> in the {{ viewName }}
    </NuxtLink>
  </div>
</template>

<script setup lang="ts">
import type { RuleResult } from "~/types/boundaryCompare";
import { overrideLabels, type ruleInBoundaryView } from "~/utils/comparePage";
import { useIdStorageStore } from "~~/stores/IdStorage";

const props = defineProps<{
  result: RuleResult;
  to: ReturnType<typeof ruleInBoundaryView>;
  groupId: string;
  boundaryName: string;
  viewName: string;
}>();

const idStorage = useIdStorageStore();

function prepareBoundaryView() {
  idStorage.$patch({ BoundaryName: props.boundaryName, selectedFilterStore: [] });
}
</script>
