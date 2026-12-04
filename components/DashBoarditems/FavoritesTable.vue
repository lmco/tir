<template>
  <div class="max-h-96 w-full overflow-y-auto rounded-md">
    <ul role="list" class="divide-y divide-gray-300 dark:divide-gray-700">
      <li
        v-for="favorite in favorites"
        :key="`${favorite.type}-${favorite.id}`"
        class="flex items-center justify-between gap-x-4 px-4 py-4 hover:bg-gray-100 dark:hover:bg-gray-800"
      >
        <button
          type="button"
          class="min-w-0 flex-1 rounded text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500"
          @click="openFavorite(favorite)"
        >
          <span class="block truncate text-sm font-semibold text-gray-900 dark:text-white">
            {{ favorite.name }}
          </span>
          <span class="mt-1 block text-xs text-gray-500 dark:text-gray-400">
            {{ favorite.typeLabel }}
          </span>
        </button>

        <button
          type="button"
          :aria-label="`Remove ${favorite.name} from favorites`"
          class="shrink-0 rounded p-1 text-yellow-400 hover:text-yellow-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500"
          @click="removeFavorite(favorite)"
        >
          <StarIcon aria-hidden="true" class="h-5 w-5 fill-current" />
        </button>
      </li>

      <li v-if="favorites.length === 0" class="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
        No favorites yet.
      </li>
    </ul>
  </div>
  <ErrorNotification
    v-if="showErrorNotification"
    :show="showErrorNotification"
    :error="errorObject"
    @show="showErrorNotification = false"
  />
</template>

<script setup>
import { ref } from "vue";
import { StarIcon } from "@heroicons/vue/24/solid";
import { useAliasStore } from "~/stores/AliasStorage";
const aliasStore = useAliasStore();
const { data: config, error } = await useFetch("/api/favorites/list");
const boundaryTerm = aliasStore.BoundaryAlias;
const companyTerm = aliasStore.CompanyAlias;
const showErrorNotification = ref(false);
const errorObject = ref();
const favorites = ref([]);

if (config.value) {
  favorites.value = [
    ...(config.value.FavoriteTiers || []).map((tier) => ({
      id: tier.id,
      name: tier.name,
      type: "Company",
      typeLabel: companyTerm,
      parentId: tier.parentId,
    })),
    ...(config.value.FavoriteBoundaries || []).map((boundary) => ({
      id: boundary.id,
      name: boundary.name,
      type: "Boundary",
      typeLabel: boundaryTerm,
      TierId: boundary.TierId,
    })),
  ];
} else if (error.value) {
  logger.error({
    service: "UserConfig",
    message: `Failed to load user config: ${error.value}`,
  });
}

const removeFavorite = async (favorite) => {
  try {
    const resource = favorite.type === "Company" ? "tiers" : "boundaries";
    await $fetch(`/api/favorites/${resource}/${favorite.id}`, {
      method: "DELETE",
    });

    favorites.value = favorites.value.filter(
      (item) => !(item.id === favorite.id && item.type === favorite.type),
    );
  } catch (error) {
    errorObject.value = error;
    showErrorNotification.value = true;
    setTimeout(() => (showErrorNotification.value = false), 6000);
  }
};

const openFavorite = async (favorite) => {
  if (favorite.type === "Company") {
    await navigateTo({
      path: "/company-boundary",
      query: {
        favoriteTierId: favorite.id,
      },
    });
  } else {
    try {
      await $fetch("/api/boundaries/summary", {
        method: "GET",
        query: { BoundaryId: favorite.id, authOnly: true },
      });

      await navigateTo({
        path: "/company-boundary/" + favorite.id,
      });
    } catch (error) {
      errorObject.value = error;
      showErrorNotification.value = true;
      setTimeout(() => (showErrorNotification.value = false), 6000);
    }
  }
};
</script>
