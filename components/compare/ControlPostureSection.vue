<template>
  <section aria-labelledby="control-posture-heading" class="rounded-lg bg-white p-4 shadow dark:bg-gray-800 sm:p-6">
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h2 id="control-posture-heading" class="text-lg font-semibold text-gray-900 dark:text-white">
          Control posture
        </h2>
        <p class="text-sm text-gray-600 dark:text-gray-400">
          {{ differenceCount }} of {{ controlCount }} controls differ.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button type="button" :class="linkButton" :disabled="rows.length === 0" @click="expandAll">Expand all</button>
        <button type="button" :class="linkButton" :disabled="expanded.size === 0" @click="expanded.clear()">
          Collapse all
        </button>
      </div>
    </div>

    <p
      v-if="families.length === 0"
      class="mt-4 rounded-md bg-gray-100 p-4 text-sm text-gray-700 dark:bg-gray-900 dark:text-gray-300"
    >
      Neither {{ boundaryTerm.toLowerCase() }} has control records to compare yet.
    </p>
    <p
      v-else-if="rows.length === 0"
      class="mt-4 rounded-md bg-gray-100 p-4 text-sm text-gray-700 dark:bg-gray-900 dark:text-gray-300"
    >
      Every control has the same status on both sides.
    </p>

    <div v-else class="mt-4">
      <ul
        role="list"
        aria-label="Count key"
        class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-gray-600 dark:text-gray-400"
      >
        <li aria-hidden="true">Counts:</li>
        <li v-for="status in STATUSES" :key="status"><CompareStatusBadge :status="status" /></li>
      </ul>
      <div class="mt-2 overflow-x-auto">
        <table class="min-w-full divide-y divide-gray-300 dark:divide-gray-700">
          <thead>
            <tr>
              <th scope="col" class="py-3 pl-2 pr-3 text-left text-sm font-semibold text-gray-800 dark:text-white">
                Family and control
              </th>
              <th scope="col" class="p-3 text-left text-sm font-semibold text-gray-800 dark:text-white">
                <span class="block text-xs font-normal text-gray-500 dark:text-gray-400">Reference</span>
                {{ referenceName }}
              </th>
              <th scope="col" class="p-3 text-left text-sm font-semibold text-gray-800 dark:text-white">
                <span class="block text-xs font-normal text-gray-500 dark:text-gray-400">Target</span>
                {{ targetName }}
              </th>
            </tr>
          </thead>
          <template v-for="family in rows" :key="family.controlFamilyId">
            <tbody class="border-t border-gray-300 dark:border-gray-700">
              <tr class="bg-gray-50 dark:bg-gray-900/40">
                <th scope="row" class="py-2 pl-2 pr-3 text-left">
                  <button
                    type="button"
                    class="flex items-center gap-x-2 rounded text-left text-sm font-semibold text-gray-900 hover:text-indigo-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-white dark:hover:text-indigo-400"
                    :aria-expanded="expanded.has(family.controlFamilyId)"
                    :aria-controls="`family-controls-${family.controlFamilyId}`"
                    @click="toggle(family.controlFamilyId)"
                  >
                    <ChevronRightIcon
                      :class="[
                        'size-4 shrink-0 transition-transform',
                        { 'rotate-90': expanded.has(family.controlFamilyId) },
                      ]"
                      aria-hidden="true"
                    />
                    {{ family.name }}
                    <span :class="['whitespace-nowrap', badgeClass(family.differences)]">
                      {{ family.differences }} {{ family.differences === 1 ? "difference" : "differences" }}
                    </span>
                  </button>
                </th>
                <td v-for="side in SIDES" :key="side.key" class="px-3 py-2">
                  <CompareStatusCounts
                    :side="side.label"
                    :group-name="family.name"
                    :statuses="STATUSES"
                    :counts="family[side.key]"
                  />
                </td>
              </tr>
            </tbody>
            <tbody
              v-show="expanded.has(family.controlFamilyId)"
              :id="`family-controls-${family.controlFamilyId}`"
              class="divide-y divide-gray-200 dark:divide-gray-700"
            >
              <tr
                v-for="control in family.controls"
                :key="`${control.ControlId}:${control.ControlEnhancementId ?? ''}`"
                :class="{ 'bg-indigo-50/60 dark:bg-indigo-500/5': isDifference(control) }"
              >
                <th scope="row" class="py-2 pl-8 pr-3 text-left text-sm font-normal text-gray-800 dark:text-gray-200">
                  <span class="font-medium">{{ control.number }}</span
                  >{{ " " }}<span class="ml-1 text-gray-600 dark:text-gray-400">{{ control.title }}</span>
                </th>
                <td class="px-3 py-2"><CompareStatusBadge :status="control.reference" /></td>
                <td class="px-3 py-2"><CompareStatusBadge :status="control.target" /></td>
              </tr>
            </tbody>
          </template>
        </table>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ChevronRightIcon } from "@heroicons/vue/20/solid";
import type { ControlFamilyPosture } from "~/types/boundaryCompare";
import type { ControlStatus } from "~/types/controlFindings";
import { countDifferences, familyRows, isDifference } from "~/utils/comparePage";

const props = defineProps<{
  families: ControlFamilyPosture[];
  referenceName: string;
  targetName: string;
  boundaryTerm: string;
  differencesOnly: boolean;
}>();

const SIDES = [
  { key: "reference", label: "Reference" },
  { key: "target", label: "Target" },
] as const;
const STATUSES: ControlStatus[] = ["Compliant", "Non_Compliant", "Not_Applicable", "Not_Reviewed"];

const linkButton =
  "rounded text-sm font-medium text-indigo-600 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:text-gray-400 disabled:no-underline dark:text-indigo-400 dark:disabled:text-gray-500";

const rows = computed(() => familyRows(props.families, props.differencesOnly));
const differenceCount = computed(() => countDifferences(props.families));
const controlCount = computed(() => props.families.reduce((sum, family) => sum + family.controls.length, 0));

const badgeClass = (differences: number) =>
  differences
    ? "rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700 ring-1 ring-inset ring-indigo-600/20 dark:bg-indigo-500/10 dark:text-indigo-300 dark:ring-indigo-400/30"
    : "rounded-md bg-gray-50 px-2 py-0.5 text-xs font-medium text-gray-600 ring-1 ring-inset ring-gray-500/20 dark:bg-gray-400/10 dark:text-gray-400 dark:ring-gray-400/20";

const expanded = reactive(new Set<number>());
const toggle = (familyId: number) => {
  if (expanded.has(familyId)) expanded.delete(familyId);
  else expanded.add(familyId);
};
const expandAll = () => rows.value.forEach((family) => expanded.add(family.controlFamilyId));
</script>
