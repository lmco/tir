<template>
  <div ref="list">
    <p
      v-if="capped.overCap"
      ref="summary"
      role="status"
      class="scroll-mt-4 py-1 text-xs text-gray-600 dark:text-gray-400"
    >
      {{ capped.summary }}
    </p>
    <slot :rules="capped.visible" :row="focusableRow" />
    <button
      v-if="capped.overCap"
      type="button"
      class="mt-3 rounded-md bg-white px-3 py-1.5 text-sm font-semibold text-gray-900 ring-1 ring-inset ring-gray-300 hover:bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:bg-gray-700 dark:text-white dark:ring-gray-600 dark:hover:bg-gray-600"
      @click="toggle"
    >
      {{ capped.action }}<span class="sr-only">{{ ` ${label}` }}</span>
    </button>
  </div>
</template>

<script setup lang="ts" generic="T">
import { capRules, RULE_LIST_CAP } from "~/utils/ruleList";

const props = defineProps<{ rules: T[]; label: string }>();

const showAll = ref(false);
const list = ref<HTMLElement>();
const summary = ref<HTMLElement>();
const capped = computed(() => capRules(props.rules, showAll.value));

const focusableRow = (index: number) => ({
  "data-rule-row": index,
  tabindex: -1,
  class: "focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500",
});

async function toggle() {
  showAll.value = !showAll.value;
  await nextTick();
  if (!showAll.value) summary.value?.scrollIntoView({ block: "nearest" });
  const row = showAll.value ? RULE_LIST_CAP : 0;
  list.value?.querySelector<HTMLElement>(`[data-rule-row="${row}"]`)?.focus({ preventScroll: !showAll.value });
}
</script>
