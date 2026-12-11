<template>
  <main class="">
    <div class="mx-auto max-w-7xl px-4 pb-12 sm:px-6 lg:px-8">
      <!-- <BoundaryItems/> -->
      <!-- <CompanyList /> -->
      <CompanyBoundaries v-if="stigLibrary?.length && rmfLibrary?.length" :stig-library="stigLibrary" />
      <div v-else class="flex h-full items-center justify-center py-12">
        <div
          class="flex w-full max-w-4xl flex-col items-center space-y-6 rounded-xl bg-white px-6 py-10 shadow-lg dark:bg-gray-800 sm:px-8"
        >
          <div class="flex items-center space-x-6">
            <ExclamationTriangleIcon class="size-12 text-yellow-400" />
            <h1 class="text-2xl font-semibold tracking-tight text-gray-900 dark:text-white">
              {{ stigLibraryError ? "Boundaries temporarily unavailable" : "STIG Library & CCI Matrix Required" }}
            </h1>
          </div>
          <p v-if="stigLibraryError" class="max-w-2xl text-center text-lg text-gray-700 dark:text-gray-300">
            Refresh this page to try loading the STIG libraries again.
          </p>
          <p v-else class="max-w-2xl text-center text-lg text-gray-700 dark:text-gray-300">
            To continue, please click the "Libraries" tab to import the required STIG library & CCI Matrix. This will
            enable essential features and ensure the proper functionality of your application. For further details,
            please refer to the <span class="font-semibold text-gray-900 dark:text-white">General User Guide</span>.
          </p>
        </div>
      </div>
    </div>
  </main>
</template>
<script setup>
import { ExclamationTriangleIcon } from "@heroicons/vue/24/outline";
import { useAlertsStore } from "~/stores/AlertsStore";

const alertsStore = useAlertsStore();
const { data: currentAlias } = await useFetch("/api/config/alias");
const boundaryView = currentAlias.value.find((alias) => alias.term === "Boundary");
const { data: stigLibrary, error: stigLibraryError } = await useFetch("/api/stigLibrary", { key: "stigLibrary" });
const { data: rmfLibrary } = await useFetch("/api/boundaries/listRMFVersions");
onMounted(() => {
  watch(
    stigLibraryError,
    (error) => {
      if (error) alertsStore.reportError("Could not load STIG libraries", error);
    },
    { immediate: true },
  );
});
</script>
