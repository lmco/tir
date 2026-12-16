<template>
  <div>
    <button
      v-if="asIcon"
      type="button"
      title="Remove provider"
      class="inline-flex items-center justify-center rounded-md p-1.5 text-gray-500 transition hover:bg-gray-100 hover:text-red-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-red-400"
      @click="openDialog"
    >
      <TrashIcon class="size-4" />
    </button>
    <button
      v-else
      type="button"
      class="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-semibold text-red-600 ring-1 ring-inset ring-red-300 transition hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2 dark:text-red-400 dark:ring-red-500/40 dark:hover:bg-red-500/10 dark:focus-visible:ring-offset-gray-800"
      @click="openDialog"
    >
      <TrashIcon class="size-4" />
      Remove
    </button>

    <ModalDialog
      :show="open"
      :title="`Remove ${name}?`"
      message="Users who sign in through this provider will no longer be able to sign in once the change is saved."
      confirm-text="Remove"
      danger
      @confirm="confirm"
      @cancel="open = false"
    >
      <p v-if="countLine" class="mt-2 text-sm text-gray-600 dark:text-gray-300" data-testid="provider-usage">
        {{ countLine }}
      </p>
      <p
        v-if="usage?.locksOut"
        class="mt-2 text-sm font-medium text-red-600 dark:text-red-400"
        data-testid="provider-usage-lockout"
      >
        Removing this provider would leave no administrator able to sign in, so saving the change will be refused.
      </p>
    </ModalDialog>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { TrashIcon } from "@heroicons/vue/24/outline";
import { useAlertsStore } from "~/stores/AlertsStore";

interface ProviderUsage {
  accounts: number;
  withoutOtherSignIn: number;
  locksOut: boolean;
}

const props = withDefaults(
  defineProps<{
    name: string;
    uid?: string;
    asIcon?: boolean;
  }>(),
  { asIcon: false, uid: undefined },
);

const emit = defineEmits<{ (event: "remove"): void }>();

const alertsStore = useAlertsStore();
const open = ref(false);
const usage = ref<ProviderUsage | null>(null);

const NEVER_SAVED: ProviderUsage = { accounts: 0, withoutOtherSignIn: 0, locksOut: false };

const countLine = computed(() => {
  if (!usage.value) return "";
  const { accounts, withoutOtherSignIn } = usage.value;
  if (accounts === 0) return "0 accounts sign in through this provider.";
  const signIn = accounts === 1 ? "account signs" : "accounts sign";
  const have = withoutOtherSignIn === 1 ? "has" : "have";
  return `${accounts} ${signIn} in through this provider, ${withoutOtherSignIn} of them ${have} no other working sign-in.`;
});

async function openDialog() {
  open.value = true;
  usage.value = null;
  if (!props.uid) {
    usage.value = NEVER_SAVED;
    return;
  }
  try {
    usage.value = await $fetch<ProviderUsage>(`/api/auth/providers/${encodeURIComponent(props.uid)}/usage`);
  } catch (error) {
    alertsStore.reportError("Could not count the accounts that sign in through this provider", error);
  }
}

function confirm() {
  open.value = false;
  emit("remove");
}
</script>
