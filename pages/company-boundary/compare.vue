<template>
  <main class="mx-auto max-w-7xl space-y-6 px-4 pb-12 pt-6 sm:px-6 lg:px-8">
    <header>
      <h1 class="text-2xl font-semibold tracking-tight text-gray-900 dark:text-white">Compare {{ pluralTerm }}</h1>
      <p class="mt-1 text-sm text-gray-600 dark:text-gray-400">
        Measure a target {{ termLower }} against a reference by control status, STIG coverage and rule deviations.
      </p>
    </header>

    <div class="flex flex-wrap items-end gap-4 rounded-lg bg-white p-4 shadow dark:bg-gray-800">
      <div class="flex min-w-64 flex-1 flex-col gap-y-1">
        <label for="compare-reference" class="text-sm font-medium text-gray-800 dark:text-gray-200">
          Reference {{ termLower }}
        </label>
        <AppSelect
          id="compare-reference"
          :model-value="selectValue(selection.reference)"
          :disabled="loadingBoundaries"
          aria-describedby="compare-pickers-hint"
          @update:model-value="pick('reference', $event)"
        >
          <option value="">Choose a {{ termLower }}</option>
          <option v-if="isUnlisted(selection.reference)" :value="String(selection.reference)">
            {{ boundaryTerm }} {{ selection.reference }} (not in your list)
          </option>
          <optgroup v-for="group in boundaryGroups" :key="group.label" :label="group.label">
            <option
              v-for="boundary in group.boundaries"
              :key="boundary.id"
              :value="String(boundary.id)"
              :disabled="boundary.id === selection.target"
            >
              {{ boundary.name }}{{ boundary.id === selection.target ? " (picked as target)" : "" }}
            </option>
          </optgroup>
        </AppSelect>
      </div>

      <button
        type="button"
        class="inline-flex items-center gap-x-1.5 rounded-md bg-white px-3 py-1.5 text-sm font-semibold text-gray-800 shadow-sm ring-1 ring-inset ring-gray-300 hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-gray-700 dark:text-white dark:ring-white/10 dark:hover:bg-gray-600"
        :disabled="!selection.reference && !selection.target"
        @click="select(swapSides(selection))"
      >
        <ArrowsRightLeftIcon class="size-4" aria-hidden="true" />
        Swap
      </button>

      <div class="flex min-w-64 flex-1 flex-col gap-y-1">
        <label for="compare-target" class="text-sm font-medium text-gray-800 dark:text-gray-200">
          Target {{ termLower }}
        </label>
        <AppSelect
          id="compare-target"
          :model-value="selectValue(selection.target)"
          :disabled="loadingBoundaries"
          aria-describedby="compare-pickers-hint"
          @update:model-value="pick('target', $event)"
        >
          <option value="">Choose a {{ termLower }}</option>
          <option v-if="isUnlisted(selection.target)" :value="String(selection.target)">
            {{ boundaryTerm }} {{ selection.target }} (not in your list)
          </option>
          <optgroup v-for="group in boundaryGroups" :key="group.label" :label="group.label">
            <option
              v-for="boundary in group.boundaries"
              :key="boundary.id"
              :value="String(boundary.id)"
              :disabled="boundary.id === selection.reference"
            >
              {{ boundary.name }}{{ boundary.id === selection.reference ? " (picked as reference)" : "" }}
            </option>
          </optgroup>
        </AppSelect>
      </div>
      <p id="compare-pickers-hint" class="w-full text-xs text-gray-500 dark:text-gray-400">
        A {{ termLower }} picked on one side cannot be picked on the other.
      </p>
    </div>

    <p v-if="boundariesProblem" role="alert" :class="[panel, 'text-red-700 dark:text-red-300']">
      Your {{ pluralTerm.toLowerCase() }} could not be listed: {{ boundariesProblem }}
    </p>

    <div v-if="!selection.reference || !selection.target" :class="[panel, 'text-center']">
      <p class="font-medium text-gray-900 dark:text-white">Choose a reference and a target {{ termLower }}.</p>
      <p class="mt-1 text-sm text-gray-600 dark:text-gray-400">
        <template v-if="!loadingBoundaries && boundaries.length === 0 && !boundariesProblem">
          You have no role on any {{ termLower }} yet.
        </template>
        <template v-else>The lists show only the {{ pluralTerm.toLowerCase() }} you have a role on.</template>
      </p>
    </div>

    <div v-else-if="isSameBoundary(selection)" role="alert" :class="panel">
      <h2 class="font-semibold text-gray-900 dark:text-white">A {{ termLower }} cannot be compared with itself</h2>
      <p class="mt-1 text-sm text-gray-700 dark:text-gray-300">
        The reference and the target are the same {{ termLower }}. Choose a different {{ termLower }} for one side.
      </p>
    </div>

    <p v-else-if="loading" role="status" :class="[panel, 'text-gray-700 dark:text-gray-300']">Comparing...</p>

    <div v-else-if="problem" role="alert" :class="panel">
      <h2 class="font-semibold text-gray-900 dark:text-white">{{ problemHeading }}</h2>
      <p v-if="problem.kind === 'access'" class="mt-1 text-sm text-gray-700 dark:text-gray-300">
        Comparing needs a role on both {{ pluralTerm.toLowerCase() }}. Your role may have been removed or the
        {{ termLower }} deleted. Choose another {{ termLower }}.
      </p>
      <p v-if="problem.message" class="mt-1 text-sm text-gray-700 dark:text-gray-300">{{ problem.message }}</p>
      <button
        v-if="problem.kind === 'unavailable'"
        type="button"
        class="mt-3 rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-indigo-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2"
        @click="loadComparison"
      >
        Try again
      </button>
    </div>

    <template v-else-if="comparison">
      <dl class="grid gap-4 rounded-lg bg-white p-4 text-sm shadow dark:bg-gray-800 sm:grid-cols-3">
        <div v-for="side in describedSides" :key="side.label">
          <dt class="text-gray-500 dark:text-gray-400">{{ side.label }}</dt>
          <dd class="font-medium text-gray-900 dark:text-white">
            <NuxtLink
              v-if="side.to"
              :to="side.to"
              class="rounded hover:text-indigo-600 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:hover:text-indigo-400"
            >
              {{ side.value }}
            </NuxtLink>
            <template v-else>{{ side.value }}</template>
          </dd>
          <dd v-if="side.detail" class="text-xs text-gray-500 dark:text-gray-400">{{ side.detail }}</dd>
        </div>
      </dl>

      <div
        class="flex w-fit flex-wrap items-center gap-x-2 rounded-lg bg-white px-4 py-3 text-sm shadow dark:bg-gray-800"
      >
        <label class="flex items-center gap-x-2 font-medium text-gray-800 dark:text-gray-200">
          <input
            type="checkbox"
            aria-describedby="differences-only-scope"
            class="size-4 rounded border-gray-300 text-indigo-600 focus:ring-2 focus:ring-indigo-500 dark:border-gray-600 dark:bg-gray-700"
            :checked="selection.differencesOnly"
            @change="select({ ...selection, differencesOnly: ($event.target as HTMLInputElement).checked })"
          />
          Differences only
        </label>
        <span id="differences-only-scope" class="text-gray-500 dark:text-gray-400">
          in the control posture and the STIGs on both
        </span>
      </div>
      <CompareControlPostureSection
        :families="comparison.controlPosture"
        :reference-name="comparison.reference.name"
        :target-name="comparison.target.name"
        :boundary-term="boundaryTerm"
        :differences-only="selection.differencesOnly"
      />
      <CompareStigCoverageSection
        :coverage="comparison.stigCoverage"
        :reference-id="comparison.reference.id"
        :target-id="comparison.target.id"
        :reference-name="comparison.reference.name"
        :target-name="comparison.target.name"
        :boundary-term="boundaryTerm"
        :differences-only="selection.differencesOnly"
      />
    </template>
  </main>
</template>

<script setup lang="ts">
import { ArrowsRightLeftIcon } from "@heroicons/vue/20/solid";
import inflection from "inflection";
import { useAlertsStore } from "~/stores/AlertsStore";
import { useAliasStore } from "~/stores/AliasStorage";
import type { BoundaryComparison, BoundaryWithRole } from "~/types/boundaryCompare";
import {
  compareProblem,
  compareQuery,
  isComparable,
  isSameBoundary,
  readCompareQuery,
  swapSides,
  type CompareProblem,
  type CompareSelection,
} from "~/utils/comparePage";

type FetchFailure = {
  statusCode?: number;
  statusMessage?: string;
  data?: {
    message?: string;
    statusMessage?: string;
    data?: { message?: string; issues?: { message?: string }[] };
  };
};

const route = useRoute();
const router = useRouter();
const aliasStore = useAliasStore();
const alertsStore = useAlertsStore();

const boundaryTerm = computed(() => aliasStore.BoundaryAlias || "Boundary");
const termLower = computed(() => boundaryTerm.value.toLowerCase());
const pluralTerm = computed(() => inflection.pluralize(boundaryTerm.value));
const panel = "rounded-lg bg-white p-6 shadow dark:bg-gray-800";

const readRoute = () => readCompareQuery(route.query as Record<string, string>);
const selection = ref<CompareSelection>(readRoute());
watch(
  () => route.query,
  () => (selection.value = readRoute()),
);

const boundaries = ref<BoundaryWithRole[]>([]);
const loadingBoundaries = ref(true);
const boundariesProblem = ref<string | null>(null);

const comparison = ref<BoundaryComparison | null>(null);
const loading = ref(isComparable(selection.value));
const problem = ref<{ kind: CompareProblem; message: string | null } | null>(null);

const boundaryGroups = computed(() => {
  const groups = new Map<string, BoundaryWithRole[]>();
  for (const boundary of boundaries.value) {
    const label = boundary.companyName ?? `No ${aliasStore.CompanyAlias || "Company"}`;
    groups.set(label, [...(groups.get(label) ?? []), boundary]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, grouped]) => ({ label, boundaries: grouped }));
});

const selectValue = (id: number | null) => (id ? String(id) : "");
const isUnlisted = (id: number | null) =>
  Boolean(id) && !loadingBoundaries.value && !boundaries.value.some((boundary) => boundary.id === id);

function select(next: CompareSelection) {
  selection.value = next;
  router.replace({ query: compareQuery(next) });
}

function pick(side: "reference" | "target", value: string) {
  select({ ...selection.value, [side]: value ? Number(value) : null });
}

function messageOf(error: unknown) {
  const failure = error as FetchFailure;
  return (
    failure.data?.data?.issues?.[0]?.message ??
    failure.data?.data?.message ??
    failure.data?.statusMessage ??
    failure.data?.message ??
    failure.statusMessage ??
    null
  );
}

async function loadBoundaries() {
  try {
    boundaries.value = await $fetch<BoundaryWithRole[]>("/api/boundaries");
  } catch (error) {
    boundariesProblem.value = messageOf(error) ?? "the request failed";
    alertsStore.reportError(`Could not list your ${pluralTerm.value.toLowerCase()}`, error);
  } finally {
    loadingBoundaries.value = false;
  }
}

let latestRequest = 0;
async function loadComparison() {
  const { reference, target } = selection.value;
  const request = ++latestRequest;
  comparison.value = null;
  problem.value = null;
  loading.value = isComparable(selection.value);
  if (!loading.value) return;

  try {
    const result = await $fetch<BoundaryComparison>(`/api/boundaries/${reference}/compare/${target}`);
    if (request === latestRequest) comparison.value = result;
  } catch (error) {
    if (request !== latestRequest) return;
    problem.value = {
      kind: compareProblem((error as FetchFailure).statusCode),
      message: messageOf(error),
    };
    if (problem.value.kind === "unavailable") alertsStore.reportError("Could not compare", error);
  } finally {
    if (request === latestRequest) loading.value = false;
  }
}

const problemHeading = computed(() => {
  if (problem.value?.kind === "access") return `You cannot open one of these ${pluralTerm.value.toLowerCase()}`;
  if (problem.value?.kind === "refused") return `These ${pluralTerm.value.toLowerCase()} cannot be compared`;
  return "The comparison could not be loaded";
});

const describedSides = computed(() => {
  const result = comparison.value!;
  return [
    {
      label: "Reference",
      value: result.reference.name,
      detail: result.reference.stigLibrary,
      to: `/company-boundary/${result.reference.id}`,
    },
    {
      label: "Target",
      value: result.target.name,
      detail: result.target.stigLibrary,
      to: `/company-boundary/${result.target.id}`,
    },
    { label: "Policy document", value: result.PolicyDocument.title, detail: null, to: null },
  ];
});

onMounted(() => {
  loadBoundaries();
  watch([() => selection.value.reference, () => selection.value.target], loadComparison, {
    immediate: true,
  });
});
</script>
