<template>
  <form
    class="space-y-2"
    @submit.prevent
  >
    <div v-if="props.hasCredentialAuth">
      <label
        for="username"
        class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
      >
        Username
      </label>
      <div class="mt-2">
        <input
          id="username"
          v-model="userInput.username"
          name="username"
          type="text"
          autocomplete="username"
          required
          class="block w-full rounded-md border-0 bg-white py-1.5 text-black shadow-sm ring-1 ring-inset ring-black/20 focus:ring-2 focus:ring-inset focus:ring-indigo-500 dark:bg-white/5 dark:text-white dark:ring-white/10 sm:text-sm sm:leading-6"
        />
      </div>
    </div>

    <div v-if="props.hasCredentialAuth">
      <div class="flex items-center justify-between">
        <label
          for="password"
          class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
        >
          Password
        </label>
      </div>
      <div class="mt-2">
        <input
          id="password"
          v-model="userInput.passwordField"
          name="password"
          type="password"
          autocomplete="current-password"
          required
          class="block w-full rounded-md border-0 bg-white py-1.5 text-black shadow-sm ring-1 ring-inset ring-black/20 focus:ring-2 focus:ring-inset focus:ring-indigo-500 dark:bg-white/5 dark:text-white dark:ring-white/10 sm:text-sm sm:leading-6"
        />
      </div>
    </div>

    <fieldset v-if="props.consentMode === 'checkbox'">
      <div class="space-y-5">
        <div class="relative flex items-start justify-center">
          <div class="flex h-6 items-center">
            <input
              id="consent-checkbox"
              v-model="userInput.agree"
              required
              type="checkbox"
              class="size-4 cursor-pointer rounded border-gray-300 text-indigo-600 focus:ring-indigo-600"
            />
          </div>
          <div class="ml-3 text-sm leading-6">
            <label
              for="consent-checkbox"
              class="font-medium text-gray-500"
            >
              I agree to the terms of the
              <a
                class="cursor-pointer font-semibold leading-6 text-indigo-400 hover:text-indigo-300"
                @click="open = true"
              >
                {{ props.title }}
              </a>
            </label>
          </div>
        </div>
      </div>
    </fieldset>

    <LoginBanner
      v-if="props.consentMode === 'checkbox'"
      v-model="open"
      :consent-text="props.consentText || ''"
      :title="props.title || ''"
      @confirm="open = false"
    />

    <div v-if="props.hasCredentialAuth">
      <button
        type="submit"
        :disabled="missingConsent"
        :title="missingConsent ? 'You must agree to the terms before continuing.' : ''"
        :class="[
          'flex w-full justify-center rounded-md px-3 py-1.5 text-sm font-semibold leading-6 shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2',
          missingConsent
            ? 'cursor-not-allowed bg-indigo-300 text-white'
            : 'bg-indigo-500 text-white hover:bg-indigo-400 focus-visible:outline-indigo-500',
        ]"
        @click="loginUser"
      >
        Sign in
      </button>
    </div>

    <LoginFailed
      :show="dialogOpen"
      :dialog-open="dialogOpen"
      :message="errorMessage"
      @change="dialogOpen = false"
    />
  </form>

  <template v-if="props.ssoProviders.length > 0">
    <div :class="props.hasCredentialAuth ? 'my-4' : 'mb-4 mt-12'">
      <div class="relative">
        <div class="absolute inset-0 flex items-center">
          <div class="w-full border-t border-gray-300"></div>
        </div>
        <div class="relative flex justify-center text-sm">
          <span class="bg-gray-100 px-4 text-gray-500 dark:bg-gray-900">
            {{ props.hasCredentialAuth ? "or sign in with" : "Sign in with" }}
          </span>
        </div>
      </div>
    </div>

    <div class="space-y-2">
      <button
        v-for="provider in props.ssoProviders"
        :key="provider.id"
        type="button"
        :disabled="missingConsent"
        :title="missingConsent ? 'You must agree to the terms before continuing.' : ''"
        :class="[
          'flex w-full justify-center rounded-md px-3 py-1.5 text-sm font-semibold leading-6 shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2',
          missingConsent
            ? 'cursor-not-allowed bg-indigo-300 text-white'
            : 'bg-indigo-500 text-white hover:bg-indigo-400 focus-visible:outline-indigo-500',
        ]"
        @click="ssoLogin(provider.href)"
      >
        {{ provider.label }}
      </button>
    </div>
  </template>
</template>

<script setup lang="ts">
import LoginFailed from "./LoginFailed.vue";
import LoginBanner from "~/components/login/LoginBanner.vue";
import { loginRefusalMessage } from "~/utils/loginRefusal";

const props = defineProps({
  authMethod: {
    type: Object as PropType<{ type: string; providerId?: string }>,
    required: true,
  },
  consentMode: {
    type: String,
    default: "checkbox",
    validator: (val: string) => ["checkbox", "modal", "none"].includes(val),
  },
  consentText: { type: String, required: false, default: "" },
  title: { type: String, required: false, default: "Login Banner" },
  ssoProviders: {
    type: Array as PropType<{ id: string; label: string; href: string }[]>,
    required: false,
    default: () => [],
  },
  hasCredentialAuth: {
    type: Boolean,
    required: false,
    default: true,
  },
  consentPending: { type: Boolean, required: false, default: false },
});

const emit = defineEmits(["connect-pending"]);

const open = ref(false);
const userInput = ref({ username: "", passwordField: "", agree: false });
const errorMessage = ref("");
const dialogOpen = ref(false);

const missingConsent = computed(() => props.consentMode === "checkbox" && !userInput.value.agree);

const route = useRoute();
const router = useRouter();

const refusal = ref<string | null>(null);

onMounted(() => {
  refusal.value = loginRefusalMessage(route.query.refused);
});

watch([refusal, () => props.consentPending], () => {
  if (!refusal.value || props.consentPending) return;
  errorMessage.value = refusal.value;
  refusal.value = null;
  dialogOpen.value = true;
  router.replace({ query: { ...route.query, refused: undefined } });
});

async function loginUser() {
  let answer:
    | {
        success?: boolean;
        message?: string;
        connectPending?: boolean;
        connect?: string;
        data?: { connect?: string };
      }
    | undefined;

  try {
    if (props.authMethod.type === "local") {
      answer = await $fetch("/api/auth/login/local", {
        method: "POST",
        body: {
          email: userInput.value.username.toLowerCase(),
          password: userInput.value.passwordField,
        },
      });
    } else if (props.authMethod.type === "ldap") {
      const url = props.authMethod.providerId
        ? `/api/auth/login/ldap?provider=${encodeURIComponent(props.authMethod.providerId)}`
        : "/api/auth/login/ldap";
      answer = await $fetch(url, {
        method: "POST",
        body: {
          credentials: {
            username: userInput.value.username.toLowerCase(),
            password: userInput.value.passwordField,
          },
        },
      });
    }
  } catch {
    errorMessage.value = "Login failed. Please try again.";
    dialogOpen.value = true;
    return;
  }

  if (answer?.connectPending) {
    emit("connect-pending");
    return;
  }

  if (answer?.success === false) {
    errorMessage.value = answer.message || "Login failed. Please try again.";
    dialogOpen.value = true;
    return;
  }

  const connect = answer?.connect ?? answer?.data?.connect;
  router.push(connect ? { path: "/home", query: { connect } } : "/home");
}

function ssoLogin(href: string) {
  globalThis.location.href = globalThis.location.origin + href;
}
</script>
