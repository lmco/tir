<template>
  <div>
    <dl class="mb-6 space-y-6 divide-y divide-gray-100 border-t border-gray-200 py-6 text-sm leading-6">
      <dd
        v-if="authConfig"
        class="mt-1 flex justify-between gap-x-6 sm:mt-0 sm:flex-auto"
      >
        <div class="text-gray-800 dark:text-white sm:w-48 sm:flex-none sm:pr-6">
          <div class="text-lg font-medium">Default Login Tab</div>
          <p class="mt-1 text-sm text-gray-500 dark:text-gray-400">
            Choose the tab shown when users open the login page. Only Local and LDAP providers appear as tabs; OAuth and
            OIDC providers are always visible as buttons so they cannot be set as the default.
          </p>
        </div>
        <div class="flex flex-1 flex-wrap gap-4 text-gray-800 dark:text-white">
          <label
            :class="[
              'flex items-center gap-2',
              authConfig.local.enable ? 'cursor-pointer' : 'cursor-not-allowed opacity-50',
            ]"
          >
            <input
              v-model="authConfig.defaultLoginProvider"
              type="radio"
              value="local"
              :disabled="!authConfig.local.enable"
              class="text-indigo-600"
            />
            <span class="text-sm">Local</span>
          </label>
          <label
            v-for="p in authConfig.ldap"
            :key="p.id"
            :class="['flex items-center gap-2', p.enable ? 'cursor-pointer' : 'cursor-not-allowed opacity-50']"
          >
            <input
              v-model="authConfig.defaultLoginProvider"
              type="radio"
              :value="`ldap:${p.id}`"
              :disabled="!p.enable"
              class="text-indigo-600"
            />
            <span class="text-sm">{{ p.label }}</span>
          </label>
        </div>
      </dd>

      <AuthLocalProvider
        v-if="authConfig"
        v-model:local="authConfig.local"
      />

      <template v-if="authConfig">
        <AuthLDAPProvider
          v-for="(provider, idx) in authConfig.ldap"
          :key="provider.id"
          v-model:secret="providerSecrets[provider.id]"
          :provider="provider"
          @remove="removeLDAP(idx)"
        />
        <AuthOIDCProvider
          v-for="(provider, idx) in authConfig.oidc"
          :key="provider.id"
          v-model:secret="providerSecrets[provider.id]"
          :provider="provider"
          @remove="removeOIDC(idx)"
        />
        <AuthOAuthProvider
          v-for="(provider, idx) in authConfig.oauth"
          :key="provider.id"
          v-model:secret="providerSecrets[provider.id]"
          :provider="provider"
          @remove="removeOAuth(idx)"
        />
      </template>

      <dd class="flex justify-end pt-6">
        <div ref="providerMenu" class="relative inline-block text-left">
          <button
            type="button"
            class="inline-flex items-center gap-1 rounded border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-800"
            @click="showProviderMenu = !showProviderMenu"
          >
            <span class="text-lg leading-none">+</span> Add Provider
          </button>

          <div
            v-if="showProviderMenu"
            class="absolute bottom-full right-0 z-40 mb-1 w-64 rounded-md border border-gray-200 bg-white shadow-lg dark:border-gray-700 dark:bg-gray-900"
          >
            <div class="py-1">
              <button
                type="button"
                class="block w-full px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
                @click="addLDAP"
              >
                LDAP
              </button>
              <button
                type="button"
                class="block w-full px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
                @click="addOIDC"
              >
                OIDC
              </button>
              <button
                type="button"
                class="block w-full px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
                @click="addOAuth"
              >
                OAuth 2.0
              </button>
            </div>
          </div>
        </div>
      </dd>
    </dl>

    <UISaveBar
      :dirty="dirty"
      :saving="saving"
      @save="saveAuthConfig"
      @discard="discardChanges"
    />
  </div>
</template>

<script setup lang="ts">
import type { AuthConfig } from "~/types/auth";
import { useNotificationStore } from "~/stores/NotificationStore";

definePageMeta({ layout: "admin" });

const authConfig = ref<AuthConfig>();
const providerSecrets = ref<Record<string, string>>({});
const showProviderMenu = ref(false);
const providerMenu = ref<HTMLElement | null>(null);
const dirty = ref(false);
const saving = ref(false);

let cleanSnapshot = "";

function takeSnapshot() {
  cleanSnapshot = JSON.stringify(authConfig.value);
  providerSecrets.value = {};
  dirty.value = false;
}

function defaultProviderEnabled(): boolean {
  const cfg = authConfig.value;
  if (!cfg || !cfg.defaultLoginProvider) return true;
  if (cfg.defaultLoginProvider === "local") return cfg.local.enable;
  if (cfg.defaultLoginProvider.startsWith("ldap:")) {
    const id = cfg.defaultLoginProvider.slice("ldap:".length);
    return Boolean(cfg.ldap.find((p) => p.id === id)?.enable);
  }
  return false;
}

function firstEnabledProvider(): string {
  const cfg = authConfig.value;
  if (!cfg) return "";
  if (cfg.local.enable) return "local";
  const ldap = cfg.ldap.find((p) => p.enable);
  return ldap ? `ldap:${ldap.id}` : "";
}

function normalizeDefaultProvider() {
  if (!authConfig.value || defaultProviderEnabled()) return;
  authConfig.value.defaultLoginProvider = firstEnabledProvider();
}

watch(
  [authConfig, providerSecrets],
  () => {
    if (!authConfig.value) return;
    normalizeDefaultProvider();
    const hasSecrets = Object.values(providerSecrets.value).some(Boolean);
    dirty.value = hasSecrets || JSON.stringify(authConfig.value) !== cleanSnapshot;
  },
  { deep: true },
);

const notificationStore = useNotificationStore();

function reportError(error: unknown, fallback: string) {
  const err = error as { data?: { statusMessage?: string; message?: string }; statusMessage?: string };
  const message = err?.data?.message || err?.data?.statusMessage || err?.statusMessage || fallback;
  notificationStore.addNotification({ type: "error", message });
}

async function loadAuthConfig() {
  try {
    authConfig.value = await $fetch<AuthConfig>("/api/config/authLoad");
    normalizeDefaultProvider();
    takeSnapshot();
  } catch (error) {
    reportError(error, "Could not load the authentication configuration.");
  }
}

function closeProviderMenuOnOutsideClick(e: MouseEvent) {
  if (providerMenu.value?.contains(e.target as Node)) return;
  showProviderMenu.value = false;
}

onMounted(async () => {
  await loadAuthConfig();
  document.addEventListener("click", closeProviderMenuOnOutsideClick);
});

onBeforeUnmount(() => {
  document.removeEventListener("click", closeProviderMenuOnOutsideClick);
});

// Ids removed in this session are never handed out again, so a replacement
// provider cannot inherit the removed one's stored secret or typed draft.
const retiredIds = new Set<string>();

function nextId(prefix: string, existing: string[]): string {
  let i = 1;
  while (existing.includes(`${prefix}-${i}`) || retiredIds.has(`${prefix}-${i}`)) i++;
  return `${prefix}-${i}`;
}

function retireProvider(list: { id: string }[] | undefined, idx: number) {
  const [removed] = list?.splice(idx, 1) ?? [];
  if (!removed) return;
  retiredIds.add(removed.id);
  delete providerSecrets.value[removed.id];
}

function callbackUrl(): string {
  if (globalThis.window === undefined) return "";
  return `${globalThis.location.origin}/api/auth/callback`;
}

function addLDAP() {
  if (!authConfig.value) return;
  showProviderMenu.value = false;
  const id = nextId(
    "ldap",
    authConfig.value.ldap.map((p) => p.id),
  );
  authConfig.value.ldap.push({
    id,
    label: "LDAP",
    template: "openldap",
    enable: false,
    url: "ldap://",
    bindDn: "",
    passwordSet: false,
    baseDn: "",
    ssl: true,
    sslInsecure: false,
    sslCa: "",
    groupAttribute: "memberOf",
    groupMappings: "",
    fallbackEmailDomain: "",
    createAccounts: true,
  });
}

function removeLDAP(idx: number) {
  retireProvider(authConfig.value?.ldap, idx);
}

function addOIDC() {
  if (!authConfig.value) return;
  showProviderMenu.value = false;
  const id = nextId(
    "oidc",
    authConfig.value.oidc.map((p) => p.id),
  );
  authConfig.value.oidc.push({
    id,
    label: "OIDC",
    enable: false,
    url: "",
    clientId: "",
    secretSet: false,
    callback: callbackUrl(),
    groupMappings: "",
    groupClaimType: "claim",
    groupClaimPath: "groups",
    sslInsecure: false,
    requireVerifiedEmail: true,
    createAccounts: true,
  });
}

function removeOIDC(idx: number) {
  retireProvider(authConfig.value?.oidc, idx);
}

function addOAuth() {
  if (!authConfig.value) return;
  showProviderMenu.value = false;
  const id = nextId(
    "oauth",
    authConfig.value.oauth.map((p) => p.id),
  );
  authConfig.value.oauth.push({
    id,
    label: "OAuth 2.0",
    providerType: "github",
    enable: false,
    baseUrl: "",
    clientId: "",
    secretSet: false,
    callback: callbackUrl(),
    groupMappings: "",
    authorizationUrl: "",
    tokenUrl: "",
    userInfoUrl: "",
    scope: "",
    groupClaimPath: "",
    requireVerifiedEmail: true,
    createAccounts: true,
  });
}

function removeOAuth(idx: number) {
  retireProvider(authConfig.value?.oauth, idx);
}

async function saveAuthConfig() {
  if (!authConfig.value) return;
  saving.value = true;
  try {
    const body = {
      defaultLoginProvider: authConfig.value.defaultLoginProvider,
      local: authConfig.value.local,
      ldap: authConfig.value.ldap.map((p) => ({
        ...p,
        ...(providerSecrets.value[p.id] ? { password: providerSecrets.value[p.id] } : {}),
      })),
      oidc: authConfig.value.oidc.map((p) => ({
        ...p,
        ...(providerSecrets.value[p.id] ? { secret: providerSecrets.value[p.id] } : {}),
      })),
      oauth: authConfig.value.oauth.map((p) => ({
        ...p,
        ...(providerSecrets.value[p.id] ? { secret: providerSecrets.value[p.id] } : {}),
      })),
    };
    await $fetch("/api/config/authSave", { method: "POST", body });
    await loadAuthConfig();
  } catch (error) {
    reportError(error, "Could not save the authentication configuration.");
  } finally {
    saving.value = false;
  }
}

async function discardChanges() {
  await loadAuthConfig();
}
</script>
