<template>
  <UTooltip
    ref="tooltip"
    :popper="{ placement: 'top' }"
    :ui="{ base: 'h-full' }"
    @focusin="tooltip?.onMouseEnter()"
    @focusout="tooltip?.onMouseLeave()"
    @keydown.esc="tooltip?.onMouseLeave()"
  >
    <span
      role="group"
      :aria-label="`${side} counts for ${groupName}`"
      tabindex="0"
      class="flex flex-wrap gap-x-3 gap-y-1 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
    >
      <CompareStatusBadge v-for="status in statuses" :key="status" :status="status" :count="counts[status]" />
    </span>
    <template #text>
      <span aria-hidden="true" class="block">
        <span class="block font-semibold">{{ groupName }}, {{ side.toLowerCase() }}</span>
        <span v-for="status in statuses" :key="status" class="block">
          {{ statusLabel(status) }}: {{ counts[status] }}
        </span>
      </span>
    </template>
  </UTooltip>
</template>

<script setup lang="ts">
import type { FindingStatus } from "~/types/boundaryCompare";
import type { ControlStatus } from "~/types/controlFindings";
import { statusLabel } from "~/utils/comparePage";

type Status = ControlStatus | FindingStatus;

defineProps<{ side: string; groupName: string; statuses: Status[]; counts: Record<string, number> }>();

const tooltip = ref<{ onMouseEnter: () => void; onMouseLeave: () => void } | null>(null);
</script>
