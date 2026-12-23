<template>
  <div>
    <LoginBanner
      v-if="consentMode === 'modal'"
      v-model="showConsentModal"
      :consent-text="consentText"
      :title="loginBannerTitle"
      @confirm="handleConsent"
    />

    <div class="flex h-screen flex-1 flex-col justify-between px-6 py-8 lg:px-8">
      <div class="sm:mx-auto sm:w-full sm:max-w-sm">
        <img
          class="mx-auto size-40"
          src="../assets/TIR_Icon.svg"
          alt="Your Company"
        />
        <h1 class="mt-8 text-center text-3xl font-bold text-gray-800 dark:text-white">Welcome to TIR</h1>
        <h4 class="mt-5 text-center text-xl font-bold text-gray-800 dark:text-white">Sign in to your account</h4>

        <ConnectNotice ref="connectNotice" />

        <div class="mt-10 sm:mx-auto sm:w-full sm:max-w-sm">
          <div
            v-if="hasCredentialAuth"
            class="sm:hidden"
          >
            <label
              for="authMethods"
              class="sr-only"
              >Select authentication method</label
            >
            <select
              id="authMethods"
              v-model="selectedAuthKey"
              name="authMethods"
              class="block w-full rounded-md border-gray-300 py-2 pl-3 pr-10 text-base sm:text-sm"
            >
              <option
                v-for="method in authMethods"
                :key="method.key"
                :value="method.key"
              >
                {{ method.name }}
              </option>
            </select>
          </div>

          <div
            v-if="hasCredentialAuth"
            class="hidden sm:block"
          >
            <div class="relative border-b border-gray-200">
              <nav
                class="-mb-px flex space-x-8 overflow-x-auto pb-px"
                aria-label="Authentication Methods"
              >
                <div
                  v-for="method in authMethods"
                  :key="method.key"
                  :class="[
                    method.key === selectedAuthKey
                      ? 'border-indigo-500 text-indigo-600'
                      : 'border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700',
                    'cursor-pointer whitespace-nowrap border-b-2 px-1 py-4 text-sm font-medium',
                  ]"
                  @click="selectedAuthKey = method.key"
                >
                  {{ method.name }}
                </div>
              </nav>
            </div>
          </div>
          <div
            v-if="sessionExpired"
            role="alert"
            class="my-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200"
          >
            Your session has expired. Please sign in again.
          </div>
          <div :class="{ 'pointer-events-none select-none opacity-50': loginDisabled }">
            <LoginForm
              :auth-method="selectedMethod"
              :consent-mode="consentMode"
              :consent-text="consentText"
              :title="loginBannerTitle"
              :sso-providers="ssoProviders"
              :has-credential-auth="hasCredentialAuth"
              :consent-pending="loginDisabled"
              @connect-pending="connectNotice?.refresh()"
            />
          </div>
        </div>
      </div>
      <div class="relative self-center">
        <Footer />
      </div>
    </div>
    <Notifications />
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue";
import LoginForm from "~/components/login/LoginForm.vue";
import Footer from "~/components/Footer.vue";
import LoginBanner from "~/components/login/LoginBanner.vue";
import ConnectNotice from "~/components/login/ConnectNotice.vue";
import Notifications from "~/components/Notifications.vue";

definePageMeta({ layout: false });

const route = useRoute();
const sessionExpired = computed(() => route.query.sessionExpired === "true");
const connectNotice = ref<InstanceType<typeof ConnectNotice> | null>(null);

const { data: authStatus } = await useFetch("/api/auth/authStatus", {
  lazy: false,
  server: true,
});

const enabledAuth = computed(
  () =>
    authStatus.value || {
      local: true,
      ldapProviders: [],
      oidcProviders: [],
      oauthProviders: [],
      defaultLoginProvider: "local",
    },
);

const ssoProviders = computed(() => [
  ...(enabledAuth.value.oidcProviders || []).map((p: { id: string; label: string }) => ({
    ...p,
    href: `/api/auth/login/oidc?provider=${encodeURIComponent(p.id)}`,
  })),
  ...(enabledAuth.value.oauthProviders || []).map((p: { id: string; label: string }) => ({
    ...p,
    href: `/api/auth/login/oauth?provider=${encodeURIComponent(p.id)}`,
  })),
]);

const consentMode = ref<"modal" | "checkbox" | "none">("none");
const consentText = ref("");
const showConsentModal = ref(false);
const loginDisabled = ref(false);
const loginBannerTitle = ref("");

const { data: loginBanner, error } = await useFetch("/api/config/loginBanner", {
  lazy: false,
  server: true,
});

if (loginBanner.value) {
  consentMode.value = loginBanner.value.mode || "none";
  consentText.value = loginBanner.value.html || "";
  loginBannerTitle.value = loginBanner.value.title || "";

  if (consentMode.value === "modal") {
    showConsentModal.value = true;
    loginDisabled.value = true;
  }
} else if (error.value) {
  clientLogger.error({ service: "banner", message: `Failed to load login banner: ${error.value}` });
}

const handleConsent = () => {
  showConsentModal.value = false;
  loginDisabled.value = false;
};

interface AuthMethod {
  key: string;
  name: string;
  type: "local" | "ldap";
  providerId?: string;
}

const localMethod: AuthMethod = { key: "local", name: "Local", type: "local" };

const authMethods = computed<AuthMethod[]>(() => [
  ...(enabledAuth.value.local ? [localMethod] : []),
  ...(enabledAuth.value.ldapProviders || []).map((p: { id: string; label: string }) => ({
    key: `ldap:${p.id}`,
    name: p.label,
    type: "ldap" as const,
    providerId: p.id,
  })),
]);

const hasCredentialAuth = computed(() => authMethods.value.length > 0);

const defaultProvider = enabledAuth.value.defaultLoginProvider || "local";
const selectedAuthKey = ref(
  authMethods.value.find((m) => m.key === defaultProvider)?.key ?? authMethods.value[0]?.key ?? "local",
);

const selectedMethod = computed(
  () => authMethods.value.find((m) => m.key === selectedAuthKey.value) ?? localMethod,
);
</script>

<style scoped>
nav[aria-label="Authentication Methods"] {
  scrollbar-width: thin;
  scrollbar-color: #d1d5db transparent;
}
</style>
