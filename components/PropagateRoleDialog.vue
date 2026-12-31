<template>
  <TransitionRoot as="template" :show="show" appear>
    <Dialog as="div" class="relative z-20" @close="close">
      <div class="fixed inset-0 bg-gray-500/75" />
      <div class="fixed inset-0 z-20 w-screen overflow-y-auto">
        <div class="flex min-h-full items-center justify-center p-4">
          <DialogPanel
            class="w-full max-w-3xl rounded-lg bg-gray-100 p-6 text-left text-gray-800 shadow-xl dark:bg-gray-800 dark:text-gray-100"
          >
            <DialogTitle as="h2" class="text-lg font-semibold">
              {{ result ? "Propagate result" : "Propagate role" }}: {{ memberName }}
            </DialogTitle>
            <p class="mt-1 text-sm text-gray-600 dark:text-gray-300">
              <template v-if="shown">
                {{ result ? "Wrote" : "Writes" }} {{ roleName(shown.roleToWrite) }} on each
                {{ boundaryTerm.toLowerCase() }} and {{ companyTerm.toLowerCase() }} below {{ companyName }} where you
                can manage members, and lists only those. No role is lowered.
                <span v-if="shown.roleToWrite !== shown.TierRoleId">
                  A {{ companyTerm.toLowerCase() }} {{ roleName(shown.TierRoleId) }} is written as
                  {{ roleName(shown.roleToWrite) }}.
                </span>
              </template>
              <template v-else-if="!failed">Loading the preview...</template>
            </p>

            <p v-if="failed" role="alert" class="mt-4 text-sm font-semibold text-red-700 dark:text-red-400">
              <ExclamationTriangleIcon class="inline-block size-4" aria-hidden="true" />
              {{ failed }}
            </p>

            <p
              v-if="isAdmin && preview && !result"
              role="alert"
              class="mt-4 flex gap-2 rounded-md border border-amber-600 bg-amber-50 p-3 text-sm font-semibold text-amber-900 dark:border-amber-400 dark:bg-amber-950 dark:text-amber-100"
              data-testid="propagate-admin-warning"
            >
              <ExclamationTriangleIcon class="mt-0.5 size-5 shrink-0" aria-hidden="true" />
              <span>
                You are running this as an Admin. It writes this role on every {{ companyTerm.toLowerCase() }} and
                {{ boundaryTerm.toLowerCase() }} below, including those that do not inherit roles. Check the list before
                you confirm.
              </span>
            </p>

            <div v-if="shown" aria-live="polite">
              <dl v-if="targetCount > 0" class="mt-4 grid grid-cols-2 gap-2 text-center" data-testid="propagate-counts">
                <div v-for="kind in OUTCOMES" :key="kind" class="rounded-md bg-white p-2 shadow-sm dark:bg-gray-900">
                  <dt class="text-xs text-gray-600 dark:text-gray-300">{{ countLabel(kind) }}</dt>
                  <dd class="text-xl font-semibold">{{ shown.counts[kind] }}</dd>
                </div>
              </dl>

              <p v-if="targetCount === 0" class="mt-4 text-sm" data-testid="propagate-empty">
                There is no {{ boundaryTerm.toLowerCase() }} or {{ companyTerm.toLowerCase() }} below {{ companyName }}
                where you can manage members, so there is nothing to propagate.
              </p>
              <p v-else-if="!result && shown.counts.set === 0" class="mt-4 text-sm">
                Nothing to write: the member already holds an equal or stronger role everywhere listed.
              </p>
              <ul v-if="targetCount > 0" class="mt-4 max-h-96 space-y-3 overflow-y-auto pr-2 text-sm">
                <li
                  v-for="group in shown.groups"
                  :key="group.TierId"
                  :style="{ marginLeft: `${group.depth * 1.25}rem` }"
                >
                  <div class="flex flex-wrap items-baseline justify-between gap-x-4 font-semibold">
                    <span>{{ companyTerm }}: {{ group.name }}</span>
                    <span v-if="group.company" class="font-normal">
                      <OutcomeIcon :outcome="group.company.outcome" />
                      {{ outcomeText(group.company) }}
                    </span>
                    <span v-else-if="group.depth === 0" class="font-normal text-gray-600 dark:text-gray-300"
                      >where the member is</span
                    >
                  </div>
                  <ul
                    v-if="group.boundaries.length > 0"
                    class="mt-1 space-y-1 border-l border-gray-300 pl-3 dark:border-gray-600"
                  >
                    <li
                      v-for="boundary in group.boundaries"
                      :key="boundary.id"
                      class="flex flex-wrap items-baseline justify-between gap-x-4"
                    >
                      <span>{{ boundaryTerm }}: {{ boundary.name }}</span>
                      <span>
                        <OutcomeIcon :outcome="boundary.outcome" />
                        {{ outcomeText(boundary) }}
                      </span>
                    </li>
                  </ul>
                </li>
              </ul>
            </div>

            <div class="mt-6 flex justify-end gap-3">
              <button
                v-if="!result"
                type="button"
                class="rounded-md bg-white px-3 py-2 text-sm font-semibold text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:bg-gray-700 dark:text-white dark:ring-gray-600 dark:hover:bg-gray-600"
                @click="close"
              >
                {{ nothingToWrite ? "Close" : "Cancel" }}
              </button>
              <button
                v-if="!result && preview && !nothingToWrite"
                type="button"
                :disabled="running"
                class="rounded-md bg-indigo-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-not-allowed disabled:opacity-50"
                @click="confirm"
              >
                {{ running ? "Propagating..." : confirmLabel }}
              </button>
              <button
                v-if="result"
                ref="closeButton"
                type="button"
                class="rounded-md bg-indigo-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                @click="close"
              >
                Close
              </button>
            </div>
          </DialogPanel>
        </div>
      </div>
    </Dialog>
  </TransitionRoot>
</template>

<script setup lang="ts">
import { Dialog, DialogPanel, DialogTitle, TransitionRoot } from "@headlessui/vue";
import { CheckCircleIcon, ExclamationTriangleIcon, MinusCircleIcon } from "@heroicons/vue/20/solid";
import type { MemberPropagation, PropagationOutcome, PropagationTarget } from "~/types/memberPropagation";

const props = defineProps<{
  show: boolean;
  tierId: number;
  companyName: string;
  userId: number;
  memberName: string;
  isAdmin: boolean;
  roles: { id: number; name: string }[];
}>();
const emit = defineEmits<{ close: []; propagated: [] }>();

const OUTCOMES: PropagationOutcome[] = ["set", "alreadyHeld"];
const companyTerm = useAliasStore().CompanyAlias;
const boundaryTerm = useAliasStore().BoundaryAlias;

const preview = ref<MemberPropagation | null>(null);
const result = ref<MemberPropagation | null>(null);
const failed = ref("");
const running = ref(false);
const closeButton = ref<HTMLButtonElement | null>(null);
const shown = computed(() => result.value ?? preview.value);
const targetCount = computed(() =>
  shown.value ? OUTCOMES.reduce((sum, kind) => sum + shown.value!.counts[kind], 0) : 0,
);
const nothingToWrite = computed(() => preview.value?.counts.set === 0);
const confirmLabel = computed(() => `Propagate to ${preview.value?.counts.set ?? 0}`);
const url = computed(() => `/api/tiers/${props.tierId}/users/${props.userId}/propagate`);

const roleName = (roleId: number | null) => props.roles.find((role) => role.id === roleId)?.name ?? "no role";

function errorMessage(error: unknown) {
  const data = (error as { data?: { data?: { message?: string }; statusMessage?: string } })?.data;
  return data?.data?.message ?? data?.statusMessage ?? "The request failed.";
}

function countLabel(kind: PropagationOutcome) {
  if (kind === "set") return result.value ? "Role set" : "Role to set";
  return "Already equal or stronger";
}

function outcomeText(target: PropagationTarget) {
  if (target.outcome === "alreadyHeld") return `Already holds ${roleName(target.roleBefore)}`;
  const before = target.roleBefore === null ? "no role before" : `was ${roleName(target.roleBefore)}`;
  return `${result.value ? "Set to" : "Will set"} ${roleName(target.roleWritten)} (${before})`;
}

const OutcomeIcon = (iconProps: { outcome: PropagationOutcome }) => {
  const icon = { set: CheckCircleIcon, alreadyHeld: MinusCircleIcon }[iconProps.outcome];
  const color = {
    set: "text-green-700 dark:text-green-400",
    alreadyHeld: "text-gray-500 dark:text-gray-400",
  }[iconProps.outcome];
  return h(icon, { class: `inline-block size-4 align-text-bottom ${color}`, "aria-hidden": "true" });
};
OutcomeIcon.props = ["outcome"];

async function loadPreview() {
  try {
    preview.value = await $fetch<MemberPropagation>(url.value);
  } catch (error) {
    failed.value = errorMessage(error);
    useAlertsStore().reportError("Could not load the propagate preview", error);
  }
}

async function confirm() {
  if (!preview.value) return;
  running.value = true;
  failed.value = "";
  try {
    result.value = await $fetch<MemberPropagation>(url.value, {
      method: "POST",
      body: { planId: preview.value.planId },
    });
    emit("propagated");
    await nextTick();
    closeButton.value?.focus();
  } catch (error) {
    failed.value = errorMessage(error);
    useAlertsStore().reportError("Could not propagate the role", error);
    preview.value = null;
    await loadPreview();
  } finally {
    running.value = false;
  }
}

function close() {
  if (running.value) return;
  emit("close");
}

onMounted(loadPreview);
</script>
