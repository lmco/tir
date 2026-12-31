<template>
  <span class="inline-flex items-center gap-x-1.5 text-sm text-gray-800 dark:text-gray-200">
    <span :class="['size-2.5 shrink-0 rounded-full', dotClass]" aria-hidden="true" />
    <template v-if="count === undefined">{{ statusLabel(status) }}</template>
    <template v-else>
      <span class="sr-only">{{ statusLabel(status) }}</span>
      {{ count }}
    </template>
  </span>
</template>

<script setup lang="ts">
import type { FindingStatus } from "~/types/boundaryCompare";
import type { ControlStatus } from "~/types/controlFindings";
import { statusLabel } from "~/utils/comparePage";

const props = defineProps<{ status: ControlStatus | FindingStatus | null; count?: number }>();

const DOT_CLASSES: Record<ControlStatus | FindingStatus, string> = {
  Compliant: "bg-status-notafinding",
  NotAFinding: "bg-status-notafinding",
  Non_Compliant: "bg-status-open",
  Open: "bg-status-open",
  Not_Applicable: "bg-status-not_applicable",
  Not_Reviewed: "bg-status-not_reviewed",
};

const dotClass = computed(() => (props.status ? DOT_CLASSES[props.status] : "bg-gray-300 dark:bg-gray-600"));
</script>
