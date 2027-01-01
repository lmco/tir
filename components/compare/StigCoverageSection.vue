<template>
  <section aria-labelledby="stig-coverage-heading" class="rounded-lg bg-white p-4 shadow dark:bg-gray-800 sm:p-6">
    <h2 id="stig-coverage-heading" class="text-lg font-semibold text-gray-900 dark:text-white">STIG coverage</h2>
    <p
      v-if="coverage.both.length === 0"
      role="note"
      class="mt-2 rounded-md bg-amber-50 p-3 text-sm text-amber-800 ring-1 ring-inset ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-400/20"
    >
      These {{ inflection.pluralize(boundaryTerm).toLowerCase() }} have no STIGs in common. The control posture still
      compares them.
    </p>

    <div class="mt-4 grid gap-6 lg:grid-cols-2">
      <div v-for="list in onlyLists" :key="list.title">
        <h3 class="text-sm font-semibold text-gray-800 dark:text-white">
          {{ list.title }} <span class="font-normal text-gray-500 dark:text-gray-400">({{ list.stigs.length }})</span>
        </h3>
        <p class="text-xs text-gray-500 dark:text-gray-400">{{ list.name }}</p>
        <ul v-if="list.stigs.length" role="list" class="mt-2 divide-y divide-gray-200 dark:divide-gray-700">
          <li v-for="stig in list.stigs" :key="stig.id" class="py-2 text-sm">
            <span class="text-gray-800 dark:text-gray-200">{{ stig.title }}</span>
            <span class="block text-xs text-gray-500 dark:text-gray-400">{{ stigVersion(stig) }}</span>
          </li>
        </ul>
        <p v-else class="mt-2 text-sm text-gray-500 dark:text-gray-400">None</p>
      </div>
    </div>

    <div class="mt-6">
      <h3 id="stigs-on-both-heading" class="text-sm font-semibold text-gray-800 dark:text-white">
        On both <span class="font-normal text-gray-500 dark:text-gray-400">({{ coverage.both.length }})</span>
      </h3>
      <p v-if="coverage.both.length" class="text-xs text-gray-500 dark:text-gray-400">
        Each rule counts once, with one status across systems, as in the {{ termLower }} STIG view.
        {{ differingCount }} of {{ coverage.both.length }} differ.
      </p>
      <p v-if="coverage.both.length === 0" class="mt-2 text-sm text-gray-500 dark:text-gray-400">None</p>
      <p
        v-else-if="rows.length === 0"
        class="mt-2 rounded-md bg-gray-100 p-4 text-sm text-gray-700 dark:bg-gray-900 dark:text-gray-300"
      >
        Every STIG on both sides has the same release and counts, and no rule deviates.
      </p>
      <div
        v-else
        role="region"
        aria-labelledby="stigs-on-both-heading"
        tabindex="0"
        class="mt-2 overflow-x-auto rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
      >
        <table class="min-w-full divide-y divide-gray-300 dark:divide-gray-700">
          <thead>
            <tr>
              <th scope="col" class="py-3 pl-2 pr-3 text-left text-sm font-semibold text-gray-800 dark:text-white">
                STIG
              </th>
              <th scope="col" class="p-3 text-left text-sm font-semibold text-gray-800 dark:text-white">Side</th>
              <th v-for="status in FINDING_STATUSES" :key="status" scope="col" class="p-3 text-left">
                <CompareStatusBadge :status="status" class="font-semibold" />
              </th>
            </tr>
          </thead>
          <tbody
            v-for="row in rows"
            :key="`${row.reference.id}:${row.target.id}`"
            class="border-t border-gray-300 dark:border-gray-700"
          >
            <tr v-for="(side, index) in SIDES" :key="side.key">
              <th
                v-if="index === 0"
                scope="rowgroup"
                rowspan="2"
                class="py-2 pl-2 pr-3 text-left align-top text-sm font-medium text-gray-800 dark:text-gray-200"
              >
                {{ row.reference.title }}
                <template v-if="row.versionsDiffer">
                  <span :class="['mt-1 block w-fit', differsClass]">Versions differ</span>
                  <span class="mt-1 block max-w-xs text-xs font-normal text-gray-500 dark:text-gray-400">
                    The rule sets differ, so the counts do not match rule for rule.
                  </span>
                </template>
                <button
                  type="button"
                  class="mt-1 flex items-center gap-x-1 rounded text-left text-sm font-medium text-indigo-600 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-indigo-400"
                  :aria-expanded="expanded.has(row.reference.id)"
                  :aria-controls="`stig-rules-${row.reference.id}`"
                  @click="toggle(row.reference.id)"
                >
                  <ChevronRightIcon
                    :class="['size-4 shrink-0 transition-transform', { 'rotate-90': expanded.has(row.reference.id) }]"
                    aria-hidden="true"
                  />
                  {{ deviationCount(row.deviations) }}
                  <span class="sr-only">for {{ row.reference.title }}</span>
                </button>
              </th>
              <td class="whitespace-nowrap px-3 py-2 text-sm text-gray-800 dark:text-gray-200">
                <span class="block text-xs text-gray-500 dark:text-gray-400">{{ side.label }}</span>
                {{ stigVersion(row[side.key]) }}
                <span v-if="!hasAssessedRules(row[side.key])" class="block text-xs text-gray-500 dark:text-gray-400">
                  No assessed rules
                </span>
              </td>
              <td
                v-for="status in FINDING_STATUSES"
                :key="status"
                :class="[
                  'px-3 py-2',
                  row.differingStatuses.includes(status) && 'bg-indigo-50/60 font-semibold dark:bg-indigo-500/10',
                ]"
              >
                <CompareStatusBadge :status="status" :count="row[side.key].findings[status]" />
                <span v-if="row.differingStatuses.includes(status)" class="sr-only">, differs</span>
              </td>
            </tr>
            <tr v-show="expanded.has(row.reference.id)" :id="`stig-rules-${row.reference.id}`">
              <td :colspan="2 + FINDING_STATUSES.length" class="px-2 pb-4">
                <CompareRuleDeviations
                  v-if="opened.has(row.reference.id)"
                  :reference="{ id: referenceId, name: referenceName }"
                  :target="{ id: targetId, name: targetName }"
                  :stig-id="row.reference.id"
                  :title="row.reference.title"
                  :boundary-term="boundaryTerm"
                  :open="expanded.has(row.reference.id)"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ChevronRightIcon } from "@heroicons/vue/20/solid";
import inflection from "inflection";
import type { StigCoverage } from "~/types/boundaryCompare";
import { deviationCount, FINDING_STATUSES, hasAssessedRules, stigPairRows, stigVersion } from "~/utils/comparePage";

const props = defineProps<{
  coverage: StigCoverage;
  referenceId: number;
  targetId: number;
  referenceName: string;
  targetName: string;
  boundaryTerm: string;
  differencesOnly: boolean;
}>();

const SIDES = [
  { key: "reference", label: "Reference" },
  { key: "target", label: "Target" },
] as const;

const differsClass =
  "rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700 ring-1 ring-inset ring-indigo-600/20 dark:bg-indigo-500/10 dark:text-indigo-300 dark:ring-indigo-400/30";

const termLower = computed(() => props.boundaryTerm.toLowerCase());

const onlyLists = computed(() => [
  { title: "Only on the reference", name: props.referenceName, stigs: props.coverage.onlyReference },
  { title: "Only on the target", name: props.targetName, stigs: props.coverage.onlyTarget },
]);

const expanded = reactive(new Set<number>());
const opened = reactive(new Set<number>());
const toggle = (stigId: number) => {
  if (expanded.delete(stigId)) return;
  expanded.add(stigId);
  opened.add(stigId);
};

const rows = computed(() => stigPairRows(props.coverage.both, props.differencesOnly));
const differingCount = computed(() => stigPairRows(props.coverage.both, true).length);
</script>
