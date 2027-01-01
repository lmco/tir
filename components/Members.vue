<template>
  <TransitionRoot as="template" :show="openMembers">
    <Dialog as="div" class="relative z-10" @close="closeMembers">
      <TransitionChild
        as="template"
        enter="ease-out duration-300"
        enter-from="opacity-0"
        enter-to="opacity-100"
        leave="ease-in duration-200"
        leave-from="opacity-100"
        leave-to="opacity-0"
      >
        <div class="fixed inset-0 bg-gray-500/75 transition-opacity" />
      </TransitionChild>

      <div class="fixed inset-0 z-10 w-screen overflow-y-auto">
        <div class="flex min-h-full items-end justify-center p-4 text-center sm:items-center sm:p-0">
          <TransitionChild
            as="template"
            enter="ease-out duration-300"
            enter-from="opacity-0 translate-y-4 sm:translate-y-0 sm:scale-95"
            enter-to="opacity-100 translate-y-0 sm:scale-100"
            leave="ease-in duration-200"
            leave-from="opacity-100 translate-y-0 sm:scale-100"
            leave-to="opacity-0 translate-y-4 sm:translate-y-0 sm:scale-95"
          >
            <DialogPanel
              class="relative max-w-4xl rounded-lg bg-gray-100 px-4 pb-4 pt-5 text-left shadow-xl transition-all dark:bg-gray-900 sm:my-8 sm:w-full sm:p-6"
            >
              <div>
                <h1 class="block text-lg font-light leading-6 text-gray-800 dark:text-white">
                  {{ nameProp }} Members:
                </h1>
                <h1 class="mt-1 flex text-sm font-light text-gray-800 dark:text-white">
                  <UsersIcon class="mr-2 size-5 text-gray-800 dark:text-gray-100" aria-hidden="true" />Total Members:
                  {{ entityList.length }}
                </h1>
                <div v-show="editMemberList">
                  <div class="mt-8 flex rounded-md">
                    <div class="self-center text-base font-light text-gray-800 dark:text-white">Search Users:</div>
                    <div class="relative flex grow items-stretch pl-8 focus-within:z-10">
                      <Combobox v-model="selectedPerson" as="div" class="w-full">
                        <div class="relative flex">
                          <ComboboxInput
                            class="w-full rounded-l-md border-0 bg-white py-1.5 pl-3 pr-12 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                            :display-value="(user) => user?.email"
                            @change="[(query = $event.target.value)]"
                          />
                          <ComboboxButton
                            class="absolute inset-y-0 right-0 flex items-center rounded-r-md px-2 focus:outline-none"
                          >
                            <ChevronUpDownIcon class="size-5 text-gray-400" aria-hidden="true" />
                          </ComboboxButton>

                          <ComboboxOptions
                            v-if="filteredPeople.length > 0"
                            class="fixed z-10 mt-10 max-h-60 overflow-auto rounded-md bg-white py-1 text-base shadow-lg ring-1 ring-black/5 focus:outline-none sm:text-sm"
                          >
                            <ComboboxOption
                              v-for="user in filteredPeople"
                              :key="user.id"
                              v-slot="{ active, selected }"
                              :value="user"
                              as="template"
                            >
                              <li
                                :class="[
                                  'relative cursor-pointer select-none py-2 pl-3 pr-9',
                                  active ? 'bg-indigo-600 text-white' : 'text-gray-900',
                                ]"
                              >
                                <div class="flex">
                                  <span :class="['truncate', selected && 'font-semibold']">
                                    {{ user.firstName }} {{ user.lastName }}
                                  </span>
                                  <span
                                    :class="[
                                      'ml-2 truncate text-gray-500',
                                      active ? 'text-indigo-200' : 'text-gray-500',
                                    ]"
                                  >
                                    {{ user.email }}
                                  </span>
                                </div>

                                <span
                                  v-if="selected"
                                  :class="[
                                    'absolute inset-y-0 right-0 flex items-center pr-4',
                                    active ? 'text-white' : 'text-indigo-600',
                                  ]"
                                >
                                  <CheckIcon class="size-5" aria-hidden="true" />
                                </span>
                              </li>
                            </ComboboxOption>
                          </ComboboxOptions>
                        </div>
                      </Combobox>
                    </div>
                    <!-- Role Type Dropdown -->
                    <Listbox v-model="memberType" as="div">
                      <div class="relative pr-24">
                        <div class="inline-flex divide-x divide-indigo-700 rounded-md shadow-sm">
                          <div class="inline-flex items-center gap-x-1.5 bg-indigo-600 px-3 py-2 text-white shadow-sm">
                            <CheckIcon class="-ml-0.5 size-5" aria-hidden="true" />
                            <p class="text-sm font-semibold">{{ memberType.name }}</p>
                          </div>
                          <ListboxButton
                            class="inline-flex items-center rounded-l-none rounded-r-md bg-indigo-600 p-2 hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:ring-offset-2 focus:ring-offset-gray-50"
                          >
                            <ChevronDownIcon class="size-5 text-white" aria-hidden="true" />
                          </ListboxButton>
                        </div>

                        <transition
                          leave-active-class="transition ease-in duration-100"
                          leave-from-class="opacity-100"
                          leave-to-class="opacity-0"
                        >
                          <ListboxOptions
                            class="absolute z-10 mt-2 w-36 origin-top-right divide-y divide-gray-200 overflow-hidden rounded-md bg-gray-100 shadow-lg ring-1 ring-black/5 focus:outline-none"
                          >
                            <ListboxOption
                              v-for="option in rolesToAdd"
                              :key="option.id"
                              v-slot="{ active, selected }"
                              as="div"
                              :value="option"
                            >
                              <li
                                :class="[
                                  active ? 'bg-indigo-600 text-white' : 'text-gray-900',
                                  'cursor-pointer select-none p-4 text-sm',
                                ]"
                              >
                                <div class="flex flex-col">
                                  <div class="flex justify-between">
                                    <p :class="selected ? 'font-semibold' : 'font-normal'">{{ option.name }}</p>
                                    <span v-if="selected" :class="active ? 'text-white' : 'text-indigo-600'">
                                      <CheckIcon class="size-5" aria-hidden="true" />
                                    </span>
                                  </div>
                                </div>
                              </li>
                            </ListboxOption>
                          </ListboxOptions>
                        </transition>
                      </div>
                    </Listbox>
                  </div>
                  <div class="py-2 text-center">
                    <button
                      :disabled="!editMemberList"
                      type="button"
                      class="ml-3 inline-flex items-center gap-x-1.5 rounded-md bg-indigo-600 px-3 py-1 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                      @click="[addMembers()]"
                    >
                      <UserPlusIcon class="size-4 rounded-md" aria-hidden="true" />
                      Add Member
                    </button>
                    <transition
                      enter-active-class="transform ease-out duration-300 transition"
                      enter-from-class="translate-y-2 opacity-0 sm:translate-y-0 sm:translate-x-2"
                      enter-to-class="translate-y-0 opacity-100 sm:translate-x-0"
                      leave-active-class="transition ease-in duration-300"
                      leave-from-class="opacity-100"
                      leave-to-class="opacity-0"
                    >
                      <div v-if="userError" class="pt-2 text-sm text-red-500">
                        <ExclamationTriangleIcon class="inline-block size-4" aria-hidden="true" /> Member already
                        added.
                      </div>
                      <div v-else-if="roleError" class="pt-2 text-sm text-red-500">
                        <ExclamationTriangleIcon class="inline-block size-4" aria-hidden="true" /> Set another User to
                        Owner First.
                      </div>
                    </transition>
                  </div>
                </div>
                <div class="mt-2 flow-root">
                  <div class="-mx-4 -my-2 sm:-mx-6 lg:-mx-8">
                    <div class="inline-block min-w-full py-2 align-middle sm:px-6 lg:px-8">
                      <table class="min-w-full divide-y divide-gray-700">
                        <thead>
                          <tr>
                            <th
                              scope="col"
                              class="py-3.5 pl-4 pr-3 text-left text-sm font-semibold text-gray-800 dark:text-white sm:pl-0"
                            >
                              Name
                            </th>

                            <th
                              scope="col"
                              class="px-3 py-3.5 text-left text-sm font-semibold text-gray-800 dark:text-white"
                            >
                              Email
                            </th>
                            <th
                              scope="col"
                              class="px-3 py-3.5 text-left text-sm font-semibold text-gray-800 dark:text-white"
                            >
                              Role
                            </th>
                            <th scope="col" class="relative py-3.5 pl-3 pr-4 sm:pr-0">
                              <span class="sr-only">Edit</span>
                            </th>
                          </tr>
                        </thead>
                        <tbody class="max-h-16 divide-y divide-gray-800">
                          <tr v-for="entityUser in entityList" :key="entityUser.UserId">
                            <td
                              class="whitespace-nowrap py-4 pl-4 pr-3 text-sm font-medium text-gray-800 dark:text-white sm:pl-0"
                            >
                              {{ entityUser.User.firstName }} {{ entityUser.User.lastName }}
                            </td>

                            <td class="whitespace-nowrap px-3 py-4 text-sm text-gray-600 dark:text-gray-300">
                              {{ entityUser.User.email }}
                            </td>
                            <td
                              v-if="edit && entityUser.UserId === editUserId"
                              class="whitespace-nowrap px-0 py-4 text-sm text-gray-600 dark:text-gray-300"
                            >
                              <Listbox v-model="selected" as="div">
                                <div class="relative">
                                  <ListboxButton
                                    class="relative cursor-pointer rounded-md bg-white py-1.5 pl-3 pr-10 text-left text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 focus:outline-none focus:ring-2 focus:ring-indigo-600 sm:text-sm"
                                  >
                                    <span class="block truncate">{{ selected.name }}</span>
                                    <span class="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-2">
                                      <ChevronUpDownIcon class="size-5 text-gray-400" aria-hidden="true" />
                                    </span>
                                  </ListboxButton>

                                  <transition
                                    leave-active-class="transition ease-in duration-100"
                                    leave-from-class="opacity-100"
                                    leave-to-class="opacity-0"
                                  >
                                    <ListboxOptions
                                      class="absolute z-10 mt-1 max-h-60 w-full rounded-md bg-white py-1 text-base shadow-lg ring-1 ring-black/5 focus:outline-none sm:text-sm"
                                    >
                                      <ListboxOption
                                        v-for="person in rolesToGive"
                                        :key="person.id"
                                        v-slot="{ active, selected }"
                                        as="template"
                                        :value="person"
                                      >
                                        <li
                                          :class="[
                                            active ? 'bg-indigo-600 text-white' : 'text-gray-900',
                                            'relative cursor-pointer select-none py-2 pl-3 pr-9',
                                          ]"
                                        >
                                          <span
                                            :class="[selected ? 'font-semibold' : 'font-normal', 'block truncate']"
                                            >{{ person.name }}</span
                                          >

                                          <span
                                            v-if="selected"
                                            :class="[
                                              active ? 'text-white' : 'text-indigo-600',
                                              'absolute inset-y-0 right-0 flex items-center pr-4',
                                            ]"
                                          >
                                            <CheckIcon class="size-5" aria-hidden="true" />
                                          </span>
                                        </li>
                                      </ListboxOption>
                                    </ListboxOptions>
                                  </transition>
                                </div>
                              </Listbox>
                            </td>
                            <td v-else class="whitespace-nowrap px-3 py-4 text-sm text-gray-600 dark:text-gray-300">
                              {{ entityUser[entityRole].name }}
                              <p v-if="roleComesFromCompany(entityUser, roleIdKey)" class="text-xs text-gray-400">
                                from {{ companyTerm.toLowerCase() }} {{ entityUser.inheritedFrom.companyName
                                }}<span v-if="entityUser.ownRoleId"
                                  >, own role {{ roleName(entityUser.ownRoleId) }}</span
                                >
                              </p>
                            </td>
                            <td
                              v-show="editMemberList"
                              class="relative whitespace-nowrap py-4 pl-3 pr-4 text-right text-sm font-medium sm:pr-0"
                            >
                              <a
                                v-if="edit && entityUser.UserId === editUserId"
                                href="#"
                                class="text-indigo-400 hover:text-indigo-300"
                                @click="[editMembers(entityUser.User.id), (edit = false)]"
                                >Save</a
                              >
                              <a
                                v-else-if="mayEditRole(entityUser)"
                                href="#"
                                class="text-indigo-400 hover:text-indigo-300"
                                @click="
                                  [
                                    updateSelected(storedRoleId(entityUser, roleIdKey)),
                                    (editUserId = entityUser.UserId),
                                    (edit = true),
                                  ]
                                "
                                >Edit</a
                              >
                              <a
                                v-if="!entityUser.readOnly"
                                href="#"
                                class="pl-4 text-red-500 hover:text-red-400"
                                @click="removeMembers(entityUser.User.id)"
                                >Remove</a
                              >
                              <button
                                v-if="editMemberList && entityType === 'Tier' && !entityUser.readOnly"
                                type="button"
                                class="pl-4 text-indigo-700 hover:text-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600 dark:text-indigo-300 dark:hover:text-indigo-200"
                                @click="propagating = entityUser"
                              >
                                Propagate<span class="sr-only"> the role of {{ entityUser.User.email }}</span>
                              </button>
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              </div>
              <div class="mt-5 text-center">
                <button
                  type="button"
                  class="inline-flex justify-center rounded-md bg-indigo-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                  @click="closeMembers"
                >
                  Back to {{ pluralCommon }}
                </button>
              </div>
              <PropagateRoleDialog
                v-if="propagating"
                :show="true"
                :tier-id="entityId"
                :company-name="nameProp"
                :user-id="propagating.UserId"
                :member-name="`${propagating.User.firstName} ${propagating.User.lastName}`"
                :roles="Roles"
                :is-admin="user.UserRole.name === 'Admin'"
                @close="propagating = null"
                @propagated="reloadMembers"
              />
            </DialogPanel>
          </TransitionChild>
        </div>
      </div>
    </Dialog>
  </TransitionRoot>
</template>

<script setup>
import {
  Dialog,
  DialogPanel,
  TransitionChild,
  TransitionRoot,
  Combobox,
  ComboboxButton,
  ComboboxInput,
  ComboboxOption,
  ComboboxOptions,
  Listbox,
  ListboxButton,
  ListboxOption,
  ListboxOptions,
} from "@headlessui/vue";
import { CheckIcon, ChevronUpDownIcon, ExclamationTriangleIcon } from "@heroicons/vue/24/outline";
import { ChevronDownIcon, UsersIcon, UserPlusIcon } from "@heroicons/vue/20/solid";
import inflection from "inflection";
import {
  holdsOwnMembership,
  managesMembers,
  latestMemberReload,
  ownsByOwnMembership,
  roleComesFromCompany,
  storedRoleId,
} from "~/utils/memberRows";

const props = defineProps({
  openMembers: {
    type: Boolean,
    required: true,
  },
  entityId: {
    type: Number,
    required: true,
  },
  nameProp: {
    type: String,
    required: true,
  },
  entityType: {
    type: String,
    required: true,
  },
  commonName: {
    type: String,
    required: true,
  },
});
const { openMembers, entityId, nameProp, entityType, commonName } = props;
/// //Table Info

const pluarlEntity = inflection.pluralize(inflection.camelize(props.entityType, true));
const baseUrl = computed(() => `/api/${pluarlEntity}`);
const pluralCommon = inflection.pluralize(props.commonName);
const companyTerm = useAliasStore().CompanyAlias;

const { data } = await useFetch(`${baseUrl.value}/users/list`, {
  key: "memberList",
  method: "GET",
  query: { [`${entityType}Id`]: entityId },
  // body: {[`${entityType}Id`]: entityId }
});

const entityList = ref(data.value[`${entityType}_Users`]);
const entityRole = `${entityType}Role`;
const emit = defineEmits(["openClose"]);

function closeMembers() {
  emit("openClose", false);
  reloadNuxtApp({ ttl: 100 });
}

const reloadLatestMembers = latestMemberReload();

async function reloadMembers() {
  let reload;
  try {
    reload = await reloadLatestMembers(
      () => $fetch(`${baseUrl.value}/users/list`, { query: { [`${entityType}Id`]: entityId } }),
      `${entityType}_Users`,
    );
  } catch (error) {
    useAlertsStore().reportError("Could not reload the members", error);
    return;
  }
  if (reload.kind === "lost") closeMembers();
  if (reload.kind === "rows") entityList.value = reload.rows;
}

/// /////////// Add Users

const { data: users } = await useFetch("/api/users");
const { data: Roles } = await useFetch(`${baseUrl.value}/users/getRole`);
const filteredUsers = users.value.filter((o) => o.UserRoleId === 2);

const query = ref("");
const selectedPerson = ref(null);
const rolesToAdd = Roles.value.filter((role) => role.id !== 1);
const memberType = ref(rolesToAdd[0]);
let userError = ref(false);
const roleError = ref(false);

const filteredPeople = computed(() =>
  query.value === ""
    ? filteredUsers
    : filteredUsers.filter((user) => {
        return (
          user.firstName.toLowerCase().includes(query.value.toLowerCase()) ||
          user.lastName.toLowerCase().includes(query.value.toLowerCase())
        );
      }),
);

async function addMembers() {
  try {
    if (holdsOwnMembership(entityList.value, selectedPerson.value.id)) {
      userError.value = true;
      setTimeout(() => (userError.value = false), 3000);
    } else {
      const memberData = {
        UserId: selectedPerson.value.id,
        [`${entityType}Id`]: entityId,
        [`${entityType}RoleId`]: memberType.value.id,
      };
      await $fetch(`${baseUrl.value}/users/add`, {
        method: "POST",
        body: memberData,
      });
    }
  } catch (error) {
    useAlertsStore().reportError("Could not add the member", error);
  } finally {
    await reloadMembers();
  }
}
/// ///////////////// Remove users

async function removeMembers(userId) {
  try {
    const removeData = {
      UserId: userId,
      [`${entityType}Id`]: entityId,
    };
    await $fetch(`${baseUrl.value}/users/remove`, {
      method: "POST",
      body: removeData,
    });
  } catch {
    roleError.value = true;
    setTimeout(() => (roleError.value = false), 3000);
    return;
  }
  await reloadMembers();
}

/// //////// Edit Users
async function editMembers(userId) {
  try {
    const editData = {
      UserId: userId,
      [`${entityType}Id`]: entityId,
      [`${entityType}RoleId`]: selected.id,
    };
    await $fetch(`${baseUrl.value}/users/edit`, {
      method: "PUT",
      body: editData,
    });
  } catch (err) {
    roleError.value = true;
    setTimeout(() => (roleError.value = false), 3000);
  } finally {
    await reloadMembers();
  }
}
const edit = ref(false);
const editUserId = ref(null);
let selected = ref();
function updateSelected(userId) {
  selected = Roles.value[Roles.value.findIndex((o) => o.id === userId)];
}
const roleName = (roleId) => Roles.value.find((role) => role.id === roleId)?.name;
const propagating = ref(null);

/// /// Alert
function setAlertTimeout() {
  setTimeout(hideNotification, 3000);
}

function hideNotification() {
  userError.value = false;
  reloadMembers();
}

// Check Member Permissions
const { data: user } = await useFetch("/api/auth/currentUser", { method: "GET" });
const roleIdKey = `${entityType}RoleId`;
const editMemberList = computed(
  () => user.value.UserRole.name === "Admin" || managesMembers(entityList.value, user.value.id, roleIdKey),
);
const mayGiveOwner = computed(
  () => user.value.UserRole.name === "Admin" || ownsByOwnMembership(entityList.value, user.value.id, roleIdKey),
);
const mayEditRole = (row) => !row.readOnly && (mayGiveOwner.value || storedRoleId(row, roleIdKey) !== 1);
watch(entityList, (rows) => {
  const row = rows.find((member) => member.UserId === editUserId.value);
  if (!row || !mayEditRole(row)) edit.value = false;
});
const rolesToGive = computed(() =>
  mayGiveOwner.value ? Roles.value : Roles.value.filter((role) => role.id !== 1),
);
</script>
