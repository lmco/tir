<template>
  <p v-if="rollup.kind === 'marker'" class="mt-1 text-xs font-normal italic text-gray-600 dark:text-gray-400">
    {{ rollup.text }}
  </p>
  <div
    v-else-if="rollup.kind === 'loading'"
    class="mt-1 h-4 w-48 animate-pulse rounded bg-gray-400/30 motion-reduce:animate-none"
    aria-hidden="true"
  />
  <dl
    v-else-if="rollup.kind === 'counts'"
    class="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs font-normal text-gray-600 dark:text-gray-300"
  >
    <div v-for="group in groups" :key="group.label" class="flex gap-x-1 whitespace-nowrap">
      <dt>{{ group.label }}</dt>
      <dd>
        <span class="sr-only">{{ spokenCounts(group) }}</span>
        <span aria-hidden="true" class="flex gap-x-1">
          <span v-if="group.total !== undefined" class="font-semibold text-gray-900 dark:text-white">
            {{ group.total }}
          </span>
          <span v-if="group.parts.length" class="flex">
            <template v-if="group.total !== undefined">(</template>
            <template v-for="(part, index) in group.parts" :key="part.name">
              <template v-if="index > 0">/</template>
              <span :class="['font-semibold', NUMBER_CLASSES[part.color]]">{{ part.count }}</span>
            </template>
            <template v-if="group.total !== undefined">)</template>
          </span>
        </span>
      </dd>
    </div>
    <div v-if="rollup.coverage" class="whitespace-nowrap">
      <dt class="sr-only">Coverage</dt>
      <dd>{{ coveredBoundaries(rollup.coverage, aliasStore.BoundaryAlias || "Boundary") }}</dd>
    </div>
  </dl>
</template>

<script setup lang="ts">
import inflection from "inflection";
import { useAliasStore } from "~/stores/AliasStorage";
import { coveredBoundaries, rowCountGroups, spokenCounts, type RowRollup } from "~/utils/companyRollupView";

const props = defineProps<{ rollup: RowRollup }>();

const NUMBER_CLASSES: Record<string, string> = {
  red: "text-red-600 dark:text-red-400",
  orange: "text-orange-700 dark:text-orange-400",
  yellow: "text-yellow-700 dark:text-yellow-400",
  amber: "text-amber-700 dark:text-amber-400",
  sky: "text-sky-700 dark:text-sky-400",
  grey: "text-gray-600 dark:text-gray-300",
};

const aliasStore = useAliasStore();

const groups = computed(() =>
  props.rollup.kind === "counts"
    ? rowCountGroups(props.rollup.counts, inflection.pluralize(aliasStore.SystemAlias || "System"))
    : [],
);
</script>
