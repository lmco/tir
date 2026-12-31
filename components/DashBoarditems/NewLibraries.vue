<template>
  <ul role="list" class="w-full divide-y divide-gray-500">
    <li v-for="library in recentLibraries" :key="library.id" class="flex items-center justify-between gap-x-6 py-5">
      <div class="min-w-0">
        <div class="flex items-start gap-x-3">
          <p class="truncate text-sm font-semibold leading-6 text-gray-600 dark:text-gray-300">
            {{ library.filename }}
          </p>
          <p
            class="mt-0.5 whitespace-nowrap rounded-md bg-green-50 px-1.5 py-0.5 text-xs font-medium text-green-700 ring-1 ring-inset ring-green-600/20"
          >
            Added
          </p>
        </div>
        <div class="mt-1 flex items-center gap-x-2 text-xs leading-5 text-gray-500 dark:text-gray-400">
          <p class="whitespace-nowrap">
            On
            <time :datetime="library.importedDate || library.libraryDate || undefined">
              {{ formatImportedDate(library) }}
            </time>
          </p>
        </div>
      </div>
      <div class="flex flex-none items-center gap-x-4">
        <NuxtLink
          to="/libraries"
          class="rounded-md bg-white px-2.5 py-1.5 text-sm font-semibold text-gray-600 shadow-sm ring-1 ring-inset ring-gray-500 hover:bg-gray-50 dark:bg-gray-800 dark:text-gray-200 dark:ring-gray-300"
        >
          View Library<span class="sr-only">, {{ library.filename }}</span>
        </NuxtLink>
      </div>
    </li>
    <li v-if="!error && recentLibraries.length === 0" class="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
      No libraries imported yet.
    </li>
  </ul>
</template>

<script setup>
import { DateTime } from "luxon";
import { recentImportedLibraries } from "~/utils/dashboardLibraries";
import { useAlertsStore } from "~/stores/AlertsStore";

const { data: stigLibraries, error } = await useFetch("/api/stigLibrary");

onMounted(() => {
  if (error.value) useAlertsStore().reportError("Unable to load libraries", error.value);
});

const recentLibraries = computed(() => recentImportedLibraries(stigLibraries.value));

function formatImportedDate(library) {
  const raw = library.importedDate || library.libraryDate;
  if (!raw) return "";
  const dt = DateTime.fromISO(raw);
  if (!dt.isValid) return raw;
  return raw.includes("T") ? dt.toLocaleString(DateTime.DATETIME_MED) : dt.toLocaleString(DateTime.DATE_MED);
}
</script>
