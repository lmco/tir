<template>
  <div class="mt-4">
    <h4 class="font-semibold">
      <button
        type="button"
        class="flex items-center gap-x-1 rounded text-left hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        :aria-expanded="open"
        :aria-controls="listId"
        @click="open = !open"
      >
        <ChevronRightIcon :class="['size-4 shrink-0 transition-transform', { 'rotate-90': open }]" aria-hidden="true" />
        {{ heading }}
        <span class="font-normal text-gray-500 dark:text-gray-400">({{ rules.length }})</span>
      </button>
    </h4>
    <p class="text-xs text-gray-600 dark:text-gray-400">{{ boundary.name }}. Not counted as deviations.</p>
    <div v-show="open" :id="listId">
      <CompareCappedRules v-if="open" v-slot="{ rules: shown, row }" :rules="rules" :label="heading.toLowerCase()">
        <ul role="list" :aria-label="heading" class="mt-1 divide-y divide-gray-200 dark:divide-gray-700">
          <li v-for="(rule, index) in shown" :key="rule.ruleId" v-bind="row(index)">
            <div class="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 py-2">
              <div class="max-w-2xl">
                <CompareRuleHeading :rule="rule" />
                <span class="block text-xs text-gray-600 dark:text-gray-400">{{ severityLabel(rule.severity) }}</span>
              </div>
              <CompareRuleResult
                :result="rule.result"
                :to="ruleInBoundaryView(boundary.id, stigId, rule.ruleId)"
                :group-id="rule.groupId"
                :boundary-name="boundary.name"
                :view-name="viewName"
              />
            </div>
          </li>
        </ul>
      </CompareCappedRules>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ChevronRightIcon } from "@heroicons/vue/20/solid";
import type { UnmatchedRule } from "~/types/boundaryCompare";
import { ruleInBoundaryView, severityLabel } from "~/utils/comparePage";

const props = defineProps<{
  rules: UnmatchedRule[];
  side: string;
  boundary: { id: number; name: string };
  stigId: number;
  viewName: string;
}>();

const open = ref(false);
const listId = useId();
const heading = computed(() => `Rules only in the ${props.side.toLowerCase()} release`);
</script>
