<template>
  <section
    v-if="state.kind !== 'hidden'"
    ref="section"
    tabindex="-1"
    class="mb-5 focus:outline-none"
    aria-labelledby="company-rollup-heading"
  >
    <h2 id="company-rollup-heading" class="sr-only">{{ companyTerm }} totals</h2>
    <p class="sr-only" role="status">{{ announcement }}</p>

    <div v-if="state.kind === 'loading'" :class="GRID">
      <div :class="TILE">
        <div :class="[BAR, 'h-4 w-28']" />
        <div :class="[BAR, 'mt-4 h-6 w-12']" />
      </div>
      <p :class="TILE">Loading totals...</p>
      <div v-for="n in 4" :key="n" :class="[TILE, 'lg:border-l']">
        <div :class="[BAR, 'h-4 w-28']" />
        <div :class="[BAR, 'mt-5 h-6 w-44 max-w-full']" />
        <div :class="[BAR, 'mt-3 h-6 w-44 max-w-full']" />
      </div>
    </div>

    <p
      v-else-if="state.kind === 'noRole'"
      class="flex items-start gap-x-2 rounded-lg bg-gray-700/10 p-4 text-sm text-gray-700 dark:text-gray-300"
    >
      <InformationCircleIcon class="size-5 shrink-0" aria-hidden="true" />
      {{ noRoleNote }}
    </p>

    <div
      v-else-if="state.kind === 'failed'"
      class="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-gray-700/10 p-4 text-sm text-red-700 dark:text-red-300"
    >
      <p>{{ FAILED_MESSAGE }}</p>
      <button
        type="button"
        class="rounded-md bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-800"
        @click="retry"
      >
        Try again
      </button>
    </div>

    <div v-else :class="GRID">
      <div :class="TILE">
        Number of {{ systemTermPlural }}
        <p class="mt-2 text-2xl font-semibold tracking-tight text-gray-900 dark:text-white">
          {{ state.rollup.totals.systemCount }}
        </p>
      </div>
      <p :class="TILE">{{ coverageLine }}</p>
      <div v-for="tile in tiles" :key="tile.title" :class="[TILE, 'lg:border-l']">
        <component
          :is="tile.component"
          :title="tile.title"
          :items="tile.items"
          :stats1="tile.stats1"
          :stats2="tile.stats2"
        />
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { InformationCircleIcon } from "@heroicons/vue/24/outline";
import inflection from "inflection";
import ControlCounts from "~/components/ControlCounts.vue";
import SummaryCounts from "~/components/SummaryCounts.vue";
import { useAliasStore } from "~/stores/AliasStorage";
import { coverageText, ROLLUP_FAILED, type RollupState } from "~/utils/companyRollupView";
import { controlTileItems, findingTileItems, severityTileItems, vulnTileItems } from "~/utils/countTiles";

const props = defineProps<{ state: RollupState }>();
const emit = defineEmits<{ retry: [] }>();

const GRID =
  "grid grid-cols-1 overflow-hidden rounded-lg bg-gray-700/10 sm:grid-cols-2 lg:grid-flow-col lg:grid-cols-3 lg:grid-rows-2";
const TILE =
  "border-t border-black/5 px-4 py-6 text-sm font-medium leading-6 text-gray-600 dark:border-white/5 dark:text-gray-400 sm:px-6 lg:px-8";
const BAR = "animate-pulse rounded bg-gray-400/30 motion-reduce:animate-none";
const FAILED_MESSAGE = `${ROLLUP_FAILED}. You can still use the list below.`;

const aliasStore = useAliasStore();
const companyTerm = computed(() => aliasStore.CompanyAlias || "Company");
const boundaryTerm = computed(() => aliasStore.BoundaryAlias || "Boundary");
const systemTermPlural = computed(() => inflection.pluralize(aliasStore.SystemAlias || "System"));
const noRoleNote = computed(
  () => `You have no role on this ${companyTerm.value.toLowerCase()}, so its totals are not shown.`,
);

const section = ref<HTMLElement | null>(null);
function retry() {
  section.value?.focus();
  emit("retry");
}

const tiles = computed(() => {
  if (props.state.kind !== "loaded") return [];
  const { totals, unique } = props.state.rollup;
  return [
    {
      component: SummaryCounts,
      title: "STIG Findings",
      items: findingTileItems,
      stats1: totals.totalCounts,
      stats2: unique.uniqueCounts,
    },
    {
      component: SummaryCounts,
      title: "Severity Counts",
      items: severityTileItems,
      stats1: totals.totalSeverityCounts,
      stats2: unique.uniqueSeverityCounts,
    },
    {
      component: SummaryCounts,
      title: "Vuln Findings",
      items: vulnTileItems,
      stats1: totals.vulnTotalCounts,
      stats2: unique.vulnUniqueCounts,
    },
    {
      component: ControlCounts,
      title: "Control Status",
      items: controlTileItems,
      stats1: totals.assessorCounts,
      stats2: totals.auditCounts,
    },
  ];
});

const coverageLine = computed(() =>
  props.state.kind === "loaded"
    ? coverageText(props.state.rollup.coverage, { boundary: boundaryTerm.value, company: companyTerm.value })
    : "",
);

const announcement = computed(() => {
  if (props.state.kind === "loading") return "Loading totals";
  if (props.state.kind === "noRole") return noRoleNote.value;
  if (props.state.kind === "failed") return FAILED_MESSAGE;
  return coverageLine.value;
});
</script>
