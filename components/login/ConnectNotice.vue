<template>
  <div data-testid="connect-lookup" :data-lookup="lookedUp ? 'done' : 'pending'">
    <div
      v-if="pending"
      class="mt-6 rounded-md bg-indigo-50 p-4 ring-1 ring-inset ring-indigo-200 dark:bg-indigo-900/40 dark:ring-indigo-700"
      role="status"
      data-testid="connect-notice"
    >
      <h2 class="text-sm font-semibold text-indigo-900 dark:text-indigo-100">Connect your {{ providerName }} login</h2>
      <p class="mt-2 text-sm text-indigo-800 dark:text-indigo-200">
        The {{ providerName }} login for {{ pending.email }} belongs to an existing account. To connect it, sign in to
        that account within 10 minutes with its password or another of its sign-ins.
      </p>
      <button
        type="button"
        class="mt-3 text-sm font-semibold text-indigo-700 hover:text-indigo-500 dark:text-indigo-200 dark:hover:text-white"
        @click="dismiss"
      >
        Do not connect
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { IDENTITY_KIND_LABELS } from "~/types/auth";
import { useAlertsStore } from "~/stores/AlertsStore";
import { useNotificationStore } from "~/stores/NotificationStore";

interface PendingConnect {
  kind: string;
  providerLabel: string | null;
  email: string;
  expiresAt: string;
}

const pending = ref<PendingConnect | null>(null);
const lookedUp = ref(false);
const notificationStore = useNotificationStore();

const providerName = computed(() => {
  if (!pending.value) return "";
  return pending.value.providerLabel ?? IDENTITY_KIND_LABELS[pending.value.kind] ?? pending.value.kind;
});

async function refresh() {
  lookedUp.value = false;
  try {
    const answer = await $fetch<{ pending: PendingConnect | null }>("/api/auth/connect/pending");
    pending.value = answer.pending;
  } catch (error) {
    pending.value = null;
    useAlertsStore().reportError("Could not load the login waiting to be connected", error);
  } finally {
    lookedUp.value = true;
  }
}

async function dismiss() {
  try {
    await $fetch("/api/auth/connect/pending", { method: "DELETE" });
    pending.value = null;
    notificationStore.addNotification({ type: "success", message: "The login will not be connected." });
  } catch (error) {
    useAlertsStore().reportError("Could not drop the login waiting to be connected", error);
  }
}

onMounted(refresh);
defineExpose({ refresh });
</script>
