<template>
  <div class="grid grid-cols-3 gap-4 px-4 py-6 sm:px-6" data-testid="sign-ins">
    <div>
      <dt class="text-sm font-medium text-black dark:text-white">Sign-ins</dt>
      <p class="mt-1 text-sm leading-6 text-gray-400">The ways you can sign in to this account.</p>
    </div>
    <dd class="col-span-2 mt-1 text-sm leading-6 text-black dark:text-gray-200 sm:mt-0">
      <table class="min-w-full divide-y divide-gray-700">
        <thead>
          <tr>
            <th scope="col" class="px-3 py-3.5 text-left text-sm font-semibold text-black dark:text-white">Type</th>
            <th scope="col" class="px-3 py-3.5 text-left text-sm font-semibold text-black dark:text-white">Provider</th>
            <th scope="col" class="px-3 py-3.5 text-left text-sm font-semibold text-black dark:text-white">State</th>
            <th scope="col" class="px-3 py-3.5 text-left text-sm font-semibold text-black dark:text-white">
              Last sign-in
            </th>
            <th scope="col" class="relative py-3.5 pl-3 pr-4 sm:pr-6">
              <span class="sr-only">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody class="divide-y divide-gray-800">
          <tr v-if="identities.length === 0">
            <td colspan="5" class="px-3 py-4 text-sm text-gray-500 dark:text-gray-400">No sign-ins.</td>
          </tr>
          <tr v-for="identity in identities" :key="identity.id" data-testid="sign-in-row">
            <td class="whitespace-nowrap px-3 py-4 text-sm">
              {{ IDENTITY_KIND_LABELS[identity.kind] ?? identity.kind }}
            </td>
            <td class="whitespace-nowrap px-3 py-4 text-sm">{{ identity.providerLabels.join(", ") || "-" }}</td>
            <td class="whitespace-nowrap px-3 py-4 text-sm">{{ stateOf(identity) }}</td>
            <td class="whitespace-nowrap px-3 py-4 text-sm">
              <ClientOnly>{{ identity.lastLogin ? formatDate(identity.lastLogin) : "Never" }}</ClientOnly>
            </td>
            <td class="whitespace-nowrap px-6 py-4 text-right text-sm font-medium">
              <button
                type="button"
                class="text-red-600 hover:text-red-900"
                :aria-label="`Remove the ${IDENTITY_KIND_LABELS[identity.kind] ?? identity.kind} sign-in`"
                @click="removing = identity"
              >
                <TrashIcon class="size-5" aria-hidden="true" />
              </button>
            </td>
          </tr>
        </tbody>
      </table>

      <div
        v-if="held"
        class="mt-6 rounded-md border border-indigo-500 p-4"
        role="region"
        aria-labelledby="connect-confirm-title"
        data-testid="connect-confirm"
      >
        <h4 id="connect-confirm-title" class="text-sm font-semibold text-black dark:text-white">
          Connect this sign-in?
        </h4>
        <p class="mt-1 text-sm text-black dark:text-gray-200">{{ heldReport }}</p>
        <p class="mt-1 text-sm text-gray-400">
          Connect it only if you started this from your profile and the address is yours.
        </p>
        <div class="mt-3 flex">
          <button
            type="button"
            :disabled="confirming"
            class="mr-4 rounded-md bg-indigo-500 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-400 disabled:opacity-50"
            @click="cancelHeld"
          >
            Cancel
          </button>
          <button
            type="button"
            :disabled="confirming"
            class="rounded-md bg-indigo-500 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-400 disabled:opacity-50"
            @click="confirmHeld"
          >
            Connect
          </button>
        </div>
      </div>

      <div v-if="providers.length" class="mt-6">
        <h4 class="text-sm font-semibold text-black dark:text-white">Connect a sign-in</h4>
        <p class="mt-1 text-sm text-gray-400">
          Sign in through a provider to add it to this account. Its email may differ from this account's.
        </p>
        <div class="mt-3 flex flex-wrap gap-2">
          <button
            v-for="provider in providers"
            :key="provider.key"
            type="button"
            :disabled="starting"
            class="rounded-md bg-indigo-500 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-400 disabled:opacity-50"
            @click="connect(provider)"
          >
            {{ provider.label }}
          </button>
        </div>
        <form v-if="ldapProvider" class="mt-4 sm:max-w-sm" @submit.prevent="connectLdap">
          <p class="text-sm text-black dark:text-white">Your {{ ldapProvider.label }} directory sign-in</p>
          <label for="connect-ldap-username" class="mt-2 block text-sm font-medium text-black dark:text-white">
            Username
          </label>
          <input
            id="connect-ldap-username"
            v-model="ldapUsername"
            required
            type="text"
            autocomplete="off"
            class="mt-1 block w-full rounded-md border-0 bg-black/5 py-1.5 text-black shadow-sm ring-1 ring-inset ring-black/10 focus:ring-2 focus:ring-inset focus:ring-indigo-500 dark:bg-white/5 dark:text-white dark:ring-white/10 sm:text-sm sm:leading-6"
          />
          <label for="connect-ldap-password" class="mt-2 block text-sm font-medium text-black dark:text-white">
            Password
          </label>
          <input
            id="connect-ldap-password"
            v-model="ldapPassword"
            required
            type="password"
            autocomplete="off"
            class="mt-1 block w-full rounded-md border-0 bg-black/5 py-1.5 text-black shadow-sm ring-1 ring-inset ring-black/10 focus:ring-2 focus:ring-inset focus:ring-indigo-500 dark:bg-white/5 dark:text-white dark:ring-white/10 sm:text-sm sm:leading-6"
          />
          <div class="mt-4 flex">
            <button
              type="button"
              class="mr-4 rounded-md bg-indigo-500 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-400"
              @click="closeLdap"
            >
              Cancel
            </button>
            <button
              type="submit"
              :disabled="connecting"
              class="rounded-md bg-indigo-500 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-400 disabled:opacity-50"
            >
              Connect
            </button>
          </div>
        </form>
      </div>
    </dd>

    <ModalDialog
      :show="removing !== null"
      title="Remove this sign-in?"
      :message="removing ? `${describe(removing)} will no longer sign in to this account.` : ''"
      confirm-text="Remove"
      busy-text="Removing..."
      :busy="busy"
      danger
      @confirm="remove"
      @cancel="removing = null"
    />
  </div>
</template>

<script setup lang="ts">
import { TrashIcon } from "@heroicons/vue/24/outline";
import { DateTime } from "luxon";
import ModalDialog from "~/components/ModalDialog.vue";
import { useAlertsStore } from "~/stores/AlertsStore";
import { useNotificationStore } from "~/stores/NotificationStore";
import { IDENTITY_KIND_LABELS } from "~/types/auth";
import { profileConnectNotice } from "~/utils/identityConnect";

interface SignIn {
  id: number;
  kind: string;
  providerLabels: string[];
  placeholder: boolean;
  bound: boolean;
  working: boolean;
  lastLogin: string | null;
}

interface HeldSignIn {
  holdId: string;
  kind: string;
  providerLabel: string | null;
  email: string;
  expiresAt: string;
}

interface ConnectableProvider {
  key: string;
  label: string;
  type: "ldap" | "oidc" | "oauth";
  id: string;
}

const props = defineProps<{ userId: number }>();

const alertsStore = useAlertsStore();
const notificationStore = useNotificationStore();
const route = useRoute();
const router = useRouter();

const {
  data: listed,
  refresh,
  error: listError,
} = await useFetch<SignIn[]>(() => `/api/users/${props.userId}/identities`);
const { data: authStatus, error: statusError } = await useFetch("/api/auth/authStatus");
const {
  data: heldAnswer,
  refresh: refreshHeld,
  error: heldError,
} = await useFetch<{ pending: HeldSignIn | null }>("/api/auth/connect/confirm");

const identities = computed(() => listed.value ?? []);
const providers = computed<ConnectableProvider[]>(() => {
  const status = authStatus.value;
  if (!status) return [];
  const entries = (type: ConnectableProvider["type"], list: { id: string; label: string }[] = []) =>
    list.map((provider) => ({ key: `${type}:${provider.id}`, label: provider.label, type, id: provider.id }));
  return [
    ...entries("ldap", status.ldapProviders),
    ...entries("oidc", status.oidcProviders),
    ...entries("oauth", status.oauthProviders),
  ];
});

const held = computed(() => heldAnswer.value?.pending ?? null);
const heldReport = computed(() => {
  if (!held.value) return "";
  const provider = held.value.providerLabel ?? "The sign-in provider";
  if (!held.value.email) return `${provider} reported no email address for this sign-in.`;
  return `${provider} reported the address ${held.value.email} for this sign-in.`;
});
const confirming = ref(false);

const removing = ref<SignIn | null>(null);
const busy = ref(false);
const ldapProvider = ref<ConnectableProvider | null>(null);
const ldapUsername = ref("");
const ldapPassword = ref("");
const connecting = ref(false);
const starting = ref(false);

const formatDate = (iso: string) => DateTime.fromISO(iso).toLocaleString(DateTime.DATETIME_MED);

function describe(identity: SignIn) {
  const kind = IDENTITY_KIND_LABELS[identity.kind] ?? identity.kind;
  const providerLabels = identity.providerLabels.join(", ");
  return providerLabels ? `The ${kind} sign-in through ${providerLabels}` : `The ${kind} sign-in`;
}

function stateOf(identity: SignIn) {
  const states = [
    identity.kind === "local" ? null : identity.bound ? "Connected" : "Waiting for the first sign-in",
    identity.working ? null : "Not working",
  ].filter(Boolean);
  return states.join(", ") || "Set";
}

async function connect(provider: ConnectableProvider) {
  if (provider.type === "ldap") {
    ldapProvider.value = provider;
    return;
  }
  if (starting.value) return;
  starting.value = true;
  try {
    const { url } = await $fetch<{ url: string }>("/api/auth/connect/start", {
      method: "POST",
      body: { kind: provider.type, provider: provider.id },
    });
    globalThis.location.assign(url);
  } catch (error) {
    starting.value = false;
    alertsStore.reportError("Could not start connecting the sign-in", error);
  }
}

async function confirmHeld() {
  if (!held.value || confirming.value) return;
  confirming.value = true;
  try {
    const answer = await $fetch<{ success: boolean; outcome?: string; message?: string }>("/api/auth/connect/confirm", {
      method: "POST",
      body: { holdId: held.value.holdId },
    });
    notify(profileConnectNotice(answer.outcome), answer.message ?? "The login could not be connected.");
    await refresh();
  } catch (error) {
    alertsStore.reportError("Could not connect the sign-in", error);
  } finally {
    await refreshHeld();
    confirming.value = false;
  }
}

async function cancelHeld() {
  if (confirming.value) return;
  confirming.value = true;
  try {
    await $fetch("/api/auth/connect/confirm", { method: "DELETE" });
    notificationStore.addNotification({ type: "success", message: "The sign-in was not connected." });
  } catch (error) {
    alertsStore.reportError("Could not cancel connecting the sign-in", error);
  } finally {
    await refreshHeld();
    confirming.value = false;
  }
}

function closeLdap() {
  ldapProvider.value = null;
  ldapUsername.value = "";
  ldapPassword.value = "";
}

function notify(notice: ReturnType<typeof profileConnectNotice>, fallback: string) {
  notificationStore.addNotification(notice ?? { type: "error", title: "Connect a sign-in", message: fallback });
}

async function connectLdap() {
  if (!ldapProvider.value || connecting.value) return;
  connecting.value = true;
  try {
    const answer = await $fetch<{ success: boolean; outcome?: string; message?: string }>(
      `/api/auth/connect/ldap?provider=${encodeURIComponent(ldapProvider.value.id)}`,
      {
        method: "POST",
        body: { credentials: { username: ldapUsername.value, password: ldapPassword.value } },
      },
    );
    notify(profileConnectNotice(answer.outcome), answer.message ?? "The login could not be connected.");
    if (answer.success) {
      closeLdap();
      await refresh();
    }
  } catch (error) {
    alertsStore.reportError("Could not connect the sign-in", error);
  } finally {
    ldapPassword.value = "";
    connecting.value = false;
  }
}

async function remove() {
  if (!removing.value || busy.value) return;
  busy.value = true;
  try {
    await $fetch(`/api/users/${props.userId}/identities/${removing.value.id}`, { method: "DELETE" });
    notificationStore.addNotification({ type: "success", message: "The sign-in was removed." });
    await refresh();
  } catch (error) {
    alertsStore.reportError("Could not remove the sign-in", error);
  } finally {
    busy.value = false;
    removing.value = null;
  }
}

function startAgainAfterBack(event: PageTransitionEvent) {
  if (event.persisted) starting.value = false;
}

onBeforeUnmount(() => globalThis.removeEventListener("pageshow", startAgainAfterBack));

onMounted(() => {
  globalThis.addEventListener("pageshow", startAgainAfterBack);
  if (listError.value) alertsStore.reportError("Could not load your sign-ins", listError.value);
  if (statusError.value) {
    alertsStore.reportError("Could not load the sign-ins you can connect", statusError.value);
  }
  if (heldError.value) {
    alertsStore.reportError("Could not check for a sign-in to confirm", heldError.value);
  }
  if (!route.query.connect) return;
  const notice = profileConnectNotice(route.query.connect);
  if (notice) notificationStore.addNotification(notice);
  router.replace({ query: {} });
});
</script>
