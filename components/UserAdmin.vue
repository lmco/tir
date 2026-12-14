<template>
  <div class="mx-auto max-w-7xl px-4 pb-0 sm:px-6 lg:px-0">
    <div class="mx-auto max-w-7xl">
      <div class="mt-6 bg-gray-100 pt-10 dark:bg-gray-900">
        <div class="px-4 sm:px-6 lg:px-8">
          <div class="sm:flex sm:items-center">
            <div class="sm:flex-auto">
              <h1 class="text-base font-semibold leading-6 text-black dark:text-white">Users</h1>
              <p class="mt-2 text-sm text-gray-600 dark:text-gray-300">
                A list of all the users in your account including their name, title, email and role.
              </p>
            </div>
            <div class="mt-4 sm:ml-16 sm:mt-0 sm:flex-none">
              <div class="mt-4 sm:ml-16 sm:mt-0 sm:flex-none">
                <button
                  type="button"
                  class="inline-flex items-center gap-x-1.5 rounded-md bg-indigo-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                  @click="[(open = true), (edit = false)]"
                >
                  <PlusIcon class="-ml-0.5 size-5 rounded-md bg-indigo-500" aria-hidden="true" />
                  Add Users
                </button>
              </div>
            </div>
          </div>
          <div class="mt-8 flow-root">
            <div class="-mx-4 -my-2 sm:-mx-6 lg:-mx-8">
              <div class="inline-block min-w-full py-2 align-middle sm:px-0 lg:px-8">
                <table class="min-w-full divide-y divide-gray-700">
                  <thead>
                    <tr>
                      <th
                        scope="col"
                        class="py-3.5 pl-4 pr-3 text-left text-sm font-semibold text-black dark:text-white sm:pl-4"
                      >
                        Name
                      </th>
                      <th scope="col" class="px-3 py-3.5 text-left text-sm font-semibold text-black dark:text-white">
                        Role
                      </th>
                      <th scope="col" class="px-3 py-3.5 text-left text-sm font-semibold text-black dark:text-white">
                        Email
                      </th>
                      <th scope="col" class="px-3 py-3.5 text-left text-sm font-semibold text-black dark:text-white">
                        Sign-ins
                      </th>
                      <th scope="col" class="relative py-3.5 pl-3 pr-4 sm:pr-0"></th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-gray-800">
                    <tr v-for="(person, index) in data" :key="person.id">
                      <td
                        class="whitespace-nowrap py-4 pl-4 pr-3 text-sm font-medium text-black dark:text-white sm:pl-4"
                      >
                        {{ person.firstName }} {{ person.lastName }}
                      </td>
                      <td class="whitespace-nowrap px-3 py-4 text-sm text-gray-600 dark:text-gray-300">
                        {{ person.UserRole.name }}
                      </td>
                      <td class="whitespace-nowrap px-3 py-4 text-sm text-gray-600 dark:text-gray-300">
                        {{ person.email }}
                      </td>
                      <td class="whitespace-nowrap px-3 py-4 text-sm text-gray-600 dark:text-gray-300">
                        <div v-for="identity in person.identities ?? []" :key="identity.id">
                          {{ identityLine(identity) }}
                        </div>
                      </td>
                      <td class="relative whitespace-nowrap py-4 pl-3 pr-4 text-right text-sm font-medium sm:pr-0">
                        <!--3-dot menu bar with delete and edit options -->
                        <Menu as="div" class="relative ml-auto">
                          <MenuButton class="-m-2.5 block p-2.5 text-gray-800 hover:text-gray-500 dark:text-gray-100">
                            <span class="sr-only">Open options</span>
                            <EllipsisVerticalIcon class="size-6" aria-hidden="true" />
                          </MenuButton>
                          <transition
                            enter-active-class="transition ease-out duration-100"
                            enter-from-class="transform opacity-0 scale-95"
                            enter-to-class="transform opacity-100 scale-100"
                            leave-active-class="transition ease-in duration-75"
                            leave-from-class="transform opacity-100 scale-100"
                            leave-to-class="transform opacity-0 scale-95"
                          >
                            <MenuItems
                              class="absolute right-0 z-10 mt-0.5 w-32 origin-top-right divide-y divide-black/20 rounded-md border border-gray-400/50 bg-white shadow-lg ring-1 ring-gray-900/5 focus:outline-none dark:divide-white/20 dark:border-white/50 dark:bg-gray-600"
                            >
                              <MenuItem v-slot="{ active }">
                                <a
                                  :class="[
                                    active ? 'bg-gray-200 dark:bg-gray-700' : '',
                                    'block px-3 py-1 text-sm leading-6 text-gray-800 dark:text-gray-100',
                                  ]"
                                  @click="
                                    [
                                      (edit = true),
                                      (open = true),
                                      (editId = person.id),
                                      (deleteTokensOnReset = person.id !== signedInUser?.id),
                                      (attachProviderUid = ''),
                                      (editIdentities = person.identities ?? []),
                                      (attachEmail = ''),
                                      (newReset = ''),
                                      (newConfirm = ''),
                                      (newFirstName = person.firstName),
                                      (newLastName = person.lastName),
                                      (newEmail = person.email),
                                      (newRoleId = person.UserRoleId),
                                      (editTimezoneName = timeZones.at(person.TimezoneId - 1)),
                                      (newRoleName = person.UserRole.name),
                                      (selected = person.UserRole),
                                    ]
                                  "
                                  >Edit<span class="sr-only">, </span></a
                                >
                              </MenuItem>
                              <MenuItem v-slot="{ active }">
                                <a
                                  href="#"
                                  :class="[
                                    active ? 'bg-gray-200 dark:bg-gray-700' : '',
                                    'block px-3 py-1 text-sm leading-6 text-gray-800 dark:text-gray-100',
                                  ]"
                                  @click="
                                    [
                                      (openAlert = true),
                                      (currentId = person.id),
                                      (FN = person.firstName),
                                      (LN = person.lastName),
                                    ]
                                  "
                                  >Delete<span class="sr-only">, </span></a
                                >
                              </MenuItem>
                            </MenuItems>
                          </transition>
                        </Menu>
                        <!-- Delete User Alert -->
                        <TransitionRoot as="template" :show="openAlert">
                          <Dialog as="div" class="relative z-10" @close="openAlert = false">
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

                            <div class="fixed inset-0 z-10 overflow-y-auto">
                              <div
                                class="flex min-h-full items-end justify-center p-4 text-center sm:items-center sm:p-0"
                              >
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
                                    class="relative overflow-hidden rounded-lg bg-gray-100 px-4 pb-4 pt-5 text-left shadow-xl transition-all dark:bg-gray-800 sm:my-8 sm:w-full sm:max-w-lg sm:p-6"
                                  >
                                    <div class="sm:flex sm:items-start">
                                      <div
                                        class="mx-auto flex size-12 shrink-0 items-center justify-center rounded-full border-2 border-red-600 bg-gray-100 dark:bg-gray-800 sm:mx-0 sm:size-10"
                                      >
                                        <ExclamationTriangleIcon class="size-6 text-red-600" aria-hidden="true" />
                                      </div>
                                      <div class="mt-3 text-center sm:ml-4 sm:mt-0 sm:text-left">
                                        <DialogTitle
                                          as="h3"
                                          class="text-base font-semibold leading-6 text-black dark:text-gray-100"
                                        >
                                          Delete {{ FN }} {{ LN }}?</DialogTitle
                                        >
                                        <div class="mt-2">
                                          <p class="text-sm text-gray-600 dark:text-gray-300">
                                            Are you sure you want to delete this User? All of your data will be
                                            permanently removed from our servers forever. This action cannot be undone.
                                          </p>
                                        </div>
                                      </div>
                                    </div>
                                    <div class="mt-5 sm:mt-4 sm:flex sm:flex-row-reverse">
                                      <button
                                        type="button"
                                        class="inline-flex w-full justify-center rounded-md bg-red-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-red-500 sm:ml-3 sm:w-auto"
                                        @click="[(openAlert = false), deleteUser(currentId)]"
                                      >
                                        Delete
                                      </button>
                                      <button
                                        ref="cancelButtonRef"
                                        type="button"
                                        class="mt-3 inline-flex w-full justify-center rounded-md bg-white px-3 py-2 text-sm font-semibold text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 hover:bg-gray-50 sm:mt-0 sm:w-auto"
                                        @click="openAlert = false"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  </DialogPanel>
                                </TransitionChild>
                              </div>
                            </div>
                          </Dialog>
                        </TransitionRoot>
                      </td>
                    </tr>
                    <!-- Add User Form -->
                    <TransitionRoot as="template" :show="open">
                      <Dialog as="div" class="relative z-10" @close="open = false">
                        <div class="fixed inset-0" />

                        <div class="fixed inset-0 overflow-hidden">
                          <div class="absolute inset-0 overflow-hidden">
                            <div class="pointer-events-none fixed inset-y-0 right-0 flex max-w-full pl-10 sm:pl-16">
                              <TransitionChild
                                as="template"
                                enter="transform transition ease-in-out duration-500 sm:duration-700"
                                enter-from="translate-x-full"
                                enter-to="translate-x-0"
                                leave="transform transition ease-in-out duration-500 sm:duration-700"
                                leave-from="translate-x-0"
                                leave-to="translate-x-full"
                              >
                                <DialogPanel class="pointer-events-auto w-screen max-w-xs">
                                  <form
                                    class="flex h-full flex-col divide-y divide-gray-200 bg-white shadow-xl dark:bg-gray-800"
                                    @submit.prevent="edit ? editUser() : addUser()"
                                  >
                                    <div class="h-0 flex-1 overflow-y-auto">
                                      <div class="bg-indigo-700 px-4 py-6 sm:px-6">
                                        <div class="flex items-center justify-between">
                                          <DialogTitle
                                            v-if="edit === true"
                                            class="text-base font-semibold leading-6 text-white"
                                            >Edit User
                                          </DialogTitle>
                                          <DialogTitle v-else class="text-base font-semibold leading-6 text-white"
                                            >Add User
                                          </DialogTitle>
                                          <div class="ml-3 flex h-7 items-center">
                                            <button
                                              type="button"
                                              class="relative rounded-md bg-indigo-700 text-indigo-200 hover:text-white focus:outline-none focus:ring-2 focus:ring-white"
                                              @click="open = false"
                                            >
                                              <span class="absolute -inset-2.5" />
                                              <span class="sr-only">Close panel</span>
                                              <XMarkIcon class="size-6" aria-hidden="true" />
                                            </button>
                                          </div>
                                        </div>
                                        <div class="mt-1">
                                          <p v-if="!edit" class="text-sm text-indigo-300">
                                            Add your users and give them roles
                                          </p>
                                          <p v-else class="text-sm text-indigo-300">Edit your users and roles</p>
                                        </div>
                                      </div>
                                      <div class="flex flex-1 flex-col justify-between">
                                        <div class="divide-y divide-gray-200 px-4 sm:px-6">
                                          <div class="space-y-6 pb-5 pt-6">
                                            <div>
                                              <label
                                                for="project-name"
                                                class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
                                                >First Name
                                              </label>
                                              <div class="mt-2">
                                                <input
                                                  v-if="edit === true"
                                                  id="project-name"
                                                  v-model="newFirstName"
                                                  required
                                                  type="text"
                                                  name="project-name"
                                                  class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                                />
                                                <input
                                                  v-else
                                                  id="project-name"
                                                  v-model="FirstName"
                                                  required
                                                  type="text"
                                                  name="project-name"
                                                  class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                                />
                                              </div>
                                              <br />
                                              <label
                                                for="project-name"
                                                class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
                                                >Last Name
                                              </label>
                                              <div class="mt-2">
                                                <input
                                                  v-if="edit === true"
                                                  id="project-name"
                                                  v-model="newLastName"
                                                  required
                                                  type="text"
                                                  name="project-name"
                                                  class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                                />
                                                <input
                                                  v-else
                                                  id="project-name"
                                                  v-model="LastName"
                                                  required
                                                  type="text"
                                                  name="project-name"
                                                  class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                                />
                                              </div>
                                              <br />
                                              <label
                                                for="project-name"
                                                class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
                                                >Email
                                              </label>
                                              <div class="mt-2">
                                                <input
                                                  v-if="edit === true"
                                                  id="project-name"
                                                  v-model="newEmail"
                                                  required
                                                  type="email"
                                                  name="project-name"
                                                  class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                                />
                                                <input
                                                  v-else
                                                  id="project-name"
                                                  v-model="Email"
                                                  required
                                                  type="email"
                                                  name="project-name"
                                                  class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                                />
                                              </div>
                                              <template v-if="edit === true && editIdentities.length">
                                                <br />
                                                <p class="block text-sm font-medium leading-6 text-gray-800 dark:text-white">Sign-ins</p>
                                                <ul
                                                  class="mt-2 divide-y divide-gray-300 text-sm text-gray-800 dark:divide-gray-600 dark:text-gray-200"
                                                  data-testid="editor-sign-ins"
                                                >
                                                  <li
                                                    v-for="identity in editIdentities"
                                                    :key="identity.id"
                                                    class="flex items-center justify-between py-1"
                                                  >
                                                    <span>{{ identityLine(identity) }}</span>
                                                    <span class="flex shrink-0">
                                                      <button
                                                        v-if="identity.placeholder && identity.bound"
                                                        type="button"
                                                        class="ml-4 text-sm font-semibold text-red-600 hover:text-red-500"
                                                        @click="openReset(identity)"
                                                      >
                                                        Reset
                                                      </button>
                                                      <button
                                                        type="button"
                                                        class="ml-4 text-sm font-semibold text-red-600 hover:text-red-500"
                                                        @click="removingIdentity = identity"
                                                      >
                                                        Remove
                                                      </button>
                                                    </span>
                                                  </li>
                                                </ul>
                                                <ModalDialog
                                                  :show="removingIdentity !== null"
                                                  title="Remove this sign-in?"
                                                  :message="
                                                    removingIdentity
                                                      ? `${signInName(removingIdentity)} will no longer sign in to this account.`
                                                      : ''
                                                  "
                                                  confirm-text="Remove"
                                                  busy-text="Removing..."
                                                  :busy="removingBusy"
                                                  danger
                                                  @confirm="removeSignIn"
                                                  @cancel="removingIdentity = null"
                                                />
                                                <ModalDialog
                                                  :show="resettingIdentity !== null"
                                                  title="Reset this sign-in?"
                                                  confirm-text="Reset"
                                                  busy-text="Resetting..."
                                                  :busy="resetBusy"
                                                  :disabled="!resetPreviewShown"
                                                  danger
                                                  @confirm="resetSignIn"
                                                  @cancel="closeReset"
                                                >
                                                  <div
                                                    class="space-y-2 text-sm text-gray-600 dark:text-gray-300"
                                                    data-testid="reset-preview"
                                                    :data-state="resetPreviewState"
                                                  >
                                                    <p v-if="resetPreviewState === 'loading'">
                                                      Checking what the reset will do...
                                                    </p>
                                                    <p v-else-if="resetRefusal" class="font-semibold text-red-600">
                                                      {{ resetRefusal }}
                                                    </p>
                                                    <template v-else-if="resetPreview">
                                                      <p>
                                                        {{ signInName(resettingIdentity) }} first connected to this
                                                        account on {{ shownTime(resetPreview.boundAt) }} with the login
                                                        {{ resetPreview.externalKey }}.
                                                      </p>
                                                      <p>
                                                        The reset disconnects that login and ends every session of this
                                                        account. That login can never connect to this sign-in again.
                                                      </p>
                                                      <p v-if="resetPreview.pinnedProviderLabels.length">
                                                        The next sign-in through
                                                        {{ resetPreview.pinnedProviderLabels.join(" or ") }} with the
                                                        address {{ resetPreview.placeholderEmail }} connects it.
                                                      </p>
                                                    </template>
                                                    <div v-if="resetKeepable.length">
                                                      <p>
                                                        Sign-ins added since this sign-in first connected are removed
                                                        unless you keep them:
                                                      </p>
                                                      <label
                                                        v-for="added in resetKeepable"
                                                        :key="added.id"
                                                        class="mt-1 flex items-center gap-2"
                                                      >
                                                        <input
                                                          v-model="resetKeepIds"
                                                          type="checkbox"
                                                          :value="added.id"
                                                          :disabled="resetBusy"
                                                          class="size-4 rounded border-gray-300 text-indigo-600"
                                                          @change="loadResetPreview"
                                                        />
                                                        Keep {{ addedSignInName(added) }}, added
                                                        {{ shownTime(added.creationDate) }},
                                                        {{ addedSignInBinding(added) }}
                                                      </label>
                                                    </div>
                                                    <template v-if="resetPreviewShown">
                                                      <p v-if="resetPreview.passwordsCleared">
                                                        The password set since then is cleared. The account cannot sign
                                                        in with a password until a new one is set.
                                                      </p>
                                                      <p v-if="resetPreview.tokensRevoked.length">
                                                        API tokens created since then are deleted:
                                                        {{
                                                          resetPreview.tokensRevoked
                                                            .map((token) => token.name)
                                                            .join(", ")
                                                        }}.
                                                      </p>
                                                      <p>The account's role does not change.</p>
                                                      <p v-if="!resetPreview.workingSignInAfter" class="font-semibold">
                                                        After the reset this account has no working sign-in until one is
                                                        added.
                                                      </p>
                                                      <p v-if="resetPreview.ownAccount" class="font-semibold">
                                                        This is your own account. You are signed out when the reset is
                                                        done.
                                                      </p>
                                                    </template>
                                                  </div>
                                                </ModalDialog>
                                              </template>
                                              <template v-if="edit === true">
                                                <br />
                                                <label
                                                  for="add-sign-in"
                                                  class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
                                                  >Add a sign-in
                                                </label>
                                                <select
                                                  id="add-sign-in"
                                                  v-model="attachProviderUid"
                                                  name="add-sign-in"
                                                  class="mt-2 block w-full rounded-md border-0 bg-white/5 text-gray-800 shadow-sm ring-1 ring-inset ring-gray-300 focus:ring-2 focus:ring-inset focus:ring-indigo-500 dark:text-white sm:text-sm sm:leading-6 [&_*]:text-black"
                                                >
                                                  <option value="">None</option>
                                                  <option
                                                    v-for="provider in enabledProviders"
                                                    :key="provider.uid"
                                                    :value="provider.uid"
                                                  >
                                                    {{ provider.label }} ({{ IDENTITY_KIND_LABELS[provider.kind] }})
                                                  </option>
                                                </select>
                                              </template>
                                              <template v-if="edit === true && attachProviderUid">
                                                <br />
                                                <label
                                                  for="add-sign-in-email"
                                                  class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
                                                  >Email at the provider
                                                </label>
                                                <div class="mt-2">
                                                  <input
                                                    id="add-sign-in-email"
                                                    v-model="attachEmail"
                                                    type="email"
                                                    name="add-sign-in-email"
                                                    :placeholder="newEmail"
                                                    class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                                  />
                                                </div>
                                                <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
                                                  The first sign-in through this provider with this email connects to
                                                  the account. Leave it empty to use the account's email.
                                                </p>
                                              </template>
                                              <template v-if="edit != true">
                                                <br />
                                                <label
                                                  for="new-sign-in"
                                                  class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
                                                  >Signs in with
                                                </label>
                                                <select
                                                  id="new-sign-in"
                                                  v-model="newProviderUid"
                                                  name="new-sign-in"
                                                  class="mt-2 block w-full rounded-md border-0 bg-white/5 text-gray-800 shadow-sm ring-1 ring-inset ring-gray-300 focus:ring-2 focus:ring-inset focus:ring-indigo-500 dark:text-white sm:text-sm sm:leading-6 [&_*]:text-black"
                                                >
                                                  <option value="">A password</option>
                                                  <option
                                                    v-for="provider in enabledProviders"
                                                    :key="provider.uid"
                                                    :value="provider.uid"
                                                  >
                                                    {{ provider.label }} ({{ IDENTITY_KIND_LABELS[provider.kind] }})
                                                  </option>
                                                </select>
                                              </template>
                                              <template v-if="edit != true && newProviderUid">
                                                <br />
                                                <label
                                                  for="new-placeholder-email"
                                                  class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
                                                  >Email at the provider
                                                </label>
                                                <div class="mt-2">
                                                  <input
                                                    id="new-placeholder-email"
                                                    v-model="newPlaceholderEmail"
                                                    type="email"
                                                    name="new-placeholder-email"
                                                    :placeholder="Email"
                                                    class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                                  />
                                                </div>
                                                <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
                                                  The first sign-in through this provider with this email connects to
                                                  the account. Leave it empty to use the account's email.
                                                </p>
                                              </template>
                                              <br v-if="edit != true && !newProviderUid" />
                                              <label
                                                v-if="edit != true && !newProviderUid"
                                                for="project-name"
                                                class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
                                                >Set Password
                                              </label>
                                              <div class="mt-2">
                                                <input
                                                  v-if="edit != true && !newProviderUid"
                                                  id="project-name"
                                                  v-model="newPassword"
                                                  required
                                                  type="password"
                                                  name="project-name"
                                                  class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                                />
                                              </div>
                                              <!-----------------------------------------UserTimeZone---------------------------------------------------------->
                                              <br />
                                              <label
                                                for="project-name"
                                                class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
                                                >TimeZone
                                              </label>
                                              <select
                                                v-if="edit === true"
                                                id="timezone"
                                                v-model="editTimezoneName"
                                                name="timezone"
                                                class="mt-2 block w-full rounded-md border-0 bg-white/5 text-gray-800 shadow-sm ring-1 ring-inset ring-gray-300 focus:ring-2 focus:ring-inset focus:ring-indigo-500 dark:text-white sm:text-sm sm:leading-6 [&_*]:text-black"
                                                @click="console.log(editTimezoneName)"
                                              >
                                                <option v-for="time in timeZones">
                                                  {{ time }}
                                                </option>
                                              </select>
                                              <select
                                                v-else
                                                id="timezone"
                                                v-model="TimezoneName"
                                                name="timezone"
                                                class="mt-2 block w-full rounded-md border-0 bg-white/5 text-gray-800 shadow-sm ring-1 ring-inset ring-gray-300 focus:ring-2 focus:ring-inset focus:ring-indigo-500 dark:text-white sm:text-sm sm:leading-6 [&_*]:text-black"
                                                @click="console.log(TimezoneName)"
                                              >
                                                <option v-for="time in timeZones">
                                                  {{ time }}
                                                </option>
                                              </select>

                                              <!-----------------------------------------UserRoles---------------------------------------------------------->
                                              <br />
                                              <Listbox
                                                v-if="edit === true"
                                                v-model="selected"
                                                class="sm:flex sm:justify-end"
                                                as="div"
                                              >
                                                <ListboxLabel class="sr-only">Change published status </ListboxLabel>
                                                <div class="relative">
                                                  <div
                                                    class="inline-flex divide-x divide-indigo-700 rounded-md shadow-sm"
                                                  >
                                                    <div
                                                      class="inline-flex items-center gap-x-1.5 rounded-l-md bg-indigo-600 px-3 py-2 text-white shadow-sm"
                                                    >
                                                      <CheckIcon class="-ml-0.5 size-5" aria-hidden="true" />
                                                      <p class="text-sm font-semibold">{{ selected.name }}</p>
                                                    </div>
                                                    <ListboxButton
                                                      class="inline-flex items-center rounded-l-none rounded-r-md bg-indigo-600 p-2 hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:ring-offset-2 focus:ring-offset-gray-50"
                                                    >
                                                      <span class="sr-only">Change published status</span>
                                                      <ChevronDownIcon class="size-5 text-white" aria-hidden="true" />
                                                    </ListboxButton>
                                                  </div>

                                                  <transition
                                                    leave-active-class="transition ease-in duration-100"
                                                    leave-from-class="opacity-100"
                                                    leave-to-class="opacity-0"
                                                  >
                                                    <ListboxOptions
                                                      class="absolute right-0 z-10 mt-2 w-64 origin-top-right divide-y divide-gray-200 overflow-hidden rounded-md bg-white shadow-lg ring-1 ring-black/5 focus:outline-none"
                                                    >
                                                      <ListboxOption
                                                        v-for="option in roles"
                                                        :key="option.name"
                                                        v-slot="{ active, selected }"
                                                        as="template"
                                                        :value="option"
                                                      >
                                                        <li
                                                          :class="[
                                                            active ? 'bg-indigo-600 text-white' : 'text-gray-900',
                                                            'cursor-default select-none p-4 text-sm',
                                                          ]"
                                                          @click="[(newRoleId = option.id), (flag = false)]"
                                                        >
                                                          <div class="flex flex-col">
                                                            <div class="flex justify-between">
                                                              <p :class="selected ? 'font-semibold' : 'font-normal'">
                                                                {{ option.name }}
                                                              </p>
                                                              <span
                                                                v-if="selected"
                                                                :class="active ? 'text-white' : 'text-indigo-600'"
                                                              >
                                                                <CheckIcon class="size-5" aria-hidden="true" />
                                                              </span>
                                                            </div>
                                                            <!-- <p :class="[active ? 'text-indigo-200' : 'text-gray-500', 'mt-2']">{{ option.description }}</p> -->
                                                          </div>
                                                        </li>
                                                      </ListboxOption>
                                                    </ListboxOptions>
                                                  </transition>
                                                </div>
                                              </Listbox>

                                              <Listbox
                                                v-else
                                                v-model="selected"
                                                class="sm:flex sm:justify-end"
                                                as="div"
                                              >
                                                <ListboxLabel class="sr-only">Change published status </ListboxLabel>
                                                <div class="relative">
                                                  <div
                                                    class="inline-flex divide-x divide-indigo-700 rounded-md shadow-sm"
                                                  >
                                                    <div
                                                      class="inline-flex items-center gap-x-1.5 rounded-l-md bg-indigo-600 px-3 py-2 text-white shadow-sm"
                                                    >
                                                      <CheckIcon class="-ml-0.5 size-5" aria-hidden="true" />
                                                      <p class="text-sm font-semibold">{{ selected.name }}</p>
                                                    </div>
                                                    <ListboxButton
                                                      class="inline-flex items-center rounded-l-none rounded-r-md bg-indigo-600 p-2 hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:ring-offset-2 focus:ring-offset-gray-50"
                                                    >
                                                      <span class="sr-only">Change published status</span>
                                                      <ChevronDownIcon class="size-5 text-white" aria-hidden="true" />
                                                    </ListboxButton>
                                                  </div>

                                                  <transition
                                                    leave-active-class="transition ease-in duration-100"
                                                    leave-from-class="opacity-100"
                                                    leave-to-class="opacity-0"
                                                  >
                                                    <ListboxOptions
                                                      class="absolute right-0 z-10 mt-2 w-64 origin-top-right divide-y divide-gray-200 overflow-hidden rounded-md bg-white shadow-lg ring-1 ring-black/5 focus:outline-none"
                                                    >
                                                      <ListboxOption
                                                        v-for="option in roles"
                                                        :key="option.name"
                                                        v-slot="{ active, selected }"
                                                        as="template"
                                                        :value="option"
                                                      >
                                                        <li
                                                          :class="[
                                                            active ? 'bg-indigo-600 text-white' : 'text-gray-900',
                                                            'cursor-default select-none p-4 text-sm',
                                                          ]"
                                                          @click="[(RoleId = option.id)]"
                                                        >
                                                          <div class="flex flex-col">
                                                            <div class="flex justify-between">
                                                              <p :class="selected ? 'font-semibold' : 'font-normal'">
                                                                {{ option.name }}
                                                              </p>
                                                              <span
                                                                v-if="selected"
                                                                :class="active ? 'text-white' : 'text-indigo-600'"
                                                              >
                                                                <CheckIcon class="size-5" aria-hidden="true" />
                                                              </span>
                                                            </div>
                                                            <!-- <p :class="[active ? 'text-indigo-200' : 'text-gray-500', 'mt-2']">{{ option.description }}</p> -->
                                                          </div>
                                                        </li>
                                                      </ListboxOption>
                                                    </ListboxOptions>
                                                  </transition>
                                                </div>
                                              </Listbox>
                                              <!-----------------------------------------Reset Password---------------------------------------------------------->
                                              <br v-if="edit === true" />
                                              <label
                                                v-if="edit === true"
                                                for="project-name"
                                                class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
                                                >New Password
                                              </label>
                                              <div class="mt-2">
                                                <input
                                                  v-if="edit === true"
                                                  id="project-name"
                                                  v-model="newReset"
                                                  type="password"
                                                  name="project-name"
                                                  class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                                />
                                              </div>
                                              <br v-if="edit === true" />
                                              <label
                                                v-if="edit === true"
                                                for="project-name"
                                                class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
                                                >Confirm Password
                                              </label>
                                              <div class="mt-2">
                                                <input
                                                  v-if="edit === true"
                                                  id="project-name"
                                                  v-model="newConfirm"
                                                  type="password"
                                                  name="project-name"
                                                  class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                                />
                                              </div>
                                              <div v-if="edit === true && newReset" class="mt-4 flex items-start">
                                                <input
                                                  id="delete-tokens-on-reset"
                                                  v-model="deleteTokensOnReset"
                                                  name="delete-tokens-on-reset"
                                                  type="checkbox"
                                                  class="size-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-600"
                                                />
                                                <label
                                                  for="delete-tokens-on-reset"
                                                  class="ml-3 text-sm leading-6 text-gray-800 dark:text-white"
                                                >
                                                  {{
                                                    editId === signedInUser?.id
                                                      ? "Also delete my API tokens and end my other sessions"
                                                      : "Also sign this account out and delete its API tokens"
                                                  }}
                                                  <span class="block text-gray-400"
                                                    >Leave this on if someone else may know the password or a
                                                    token. Turn it off for a forgotten password.</span
                                                  >
                                                </label>
                                              </div>
                                              <br />
                                              <div
                                                v-if="
                                                  edit === true && newReset && newConfirm && newReset !== newConfirm
                                                "
                                                class="text-sm text-red-500"
                                              >
                                                Passwords Do Not Match!
                                              </div>
                                              <!-- <div
                                                          v-else="edit === true && newReset && newConfirm && newReset === newConfirm"
                                                          class="text-green-500">
                                                          Pw Do match!
                                                        </div> -->
                                            </div>
                                          </div>
                                        </div>
                                      </div>
                                    </div>
                                    <div class="flex shrink-0 justify-end p-4">
                                      <button
                                        type="button"
                                        class="rounded-md bg-white px-3 py-2 text-sm font-semibold text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 hover:bg-gray-50"
                                        @click="[(open = false)]"
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        type="submit"
                                        class="ml-4 inline-flex justify-center rounded-md bg-indigo-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                                      >
                                        Save
                                      </button>
                                    </div>
                                  </form>
                                </DialogPanel>
                              </TransitionChild>
                            </div>
                          </div>
                        </div>
                      </Dialog>
                    </TransitionRoot>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <ErrorNotification
      v-if="showErrorNotification"
      class="z-50"
      :show="showErrorNotification"
      :error="errorObject"
      @show="showErrorNotification = false"
    />
  </div>
</template>

<script setup>
import { CheckIcon, ChevronDownIcon, PlusIcon, EllipsisVerticalIcon } from "@heroicons/vue/20/solid";
import { ref } from "vue";
import {
  Dialog,
  DialogPanel,
  DialogTitle,
  TransitionChild,
  TransitionRoot,
  Menu,
  MenuButton,
  MenuItem,
  MenuItems,
  Listbox,
  ListboxButton,
  ListboxLabel,
  ListboxOption,
  ListboxOptions,
} from "@headlessui/vue";
import {
  XMarkIcon,
  ExclamationTriangleIcon,
  BellIcon,
  WrenchIcon,
  UserCircleIcon,
  UsersIcon,
  DocumentDuplicateIcon,
} from "@heroicons/vue/24/outline";
import AdminSidebar from "~/components/AdminSidebar.vue";
import ModalDialog from "~/components/ModalDialog.vue";
import { useNotificationStore } from "~/stores/NotificationStore";
import { useAlertsStore } from "~/stores/AlertsStore";
import { IDENTITY_KIND_LABELS } from "~/types/auth";

const notificationStore = useNotificationStore();
const timeZones = Intl.supportedValuesOf("timeZone");
const open = ref(false);
const openAlert = ref(false);
const FirstName = ref();
const LastName = ref();
const Email = ref("");
const Reset = ref();
const Confirm = ref();
const TimezoneName = ref(timeZones.at(1));
const currentId = ref(null);
const RoleId = ref(1);

const editId = ref("");
const newFirstName = ref("");
const newLastName = ref("");
const newEmail = ref("");
const newReset = ref("");
const newConfirm = ref("");
const deleteTokensOnReset = ref(true);
const newPassword = ref("");
const newRoleId = ref(0);
const newProviderUid = ref("");
const newPlaceholderEmail = ref("");
const attachProviderUid = ref("");
const attachEmail = ref("");
const editIdentities = ref([]);
const removingIdentity = ref(null);
const removingBusy = ref(false);
const resettingIdentity = ref(null);
const resetPreview = ref(null);
const resetPreviewState = ref("idle");
const resetRefusal = ref("");
const resetKeepIds = ref([]);
const resetKeepable = ref([]);
const resetBusy = ref(false);
const newRoleName = ref();
const flag = ref(true);
const editTimezoneName = ref();
const router = useRouter();
const showErrorNotification = ref(false);
const errorObject = ref();

const { data } = await useFetch("/api/users", { key: "userTableAPI" });
const { data: roles } = await useFetch("/api/users/roles");
const { data: signedInUser } = await useFetch("/api/auth/currentUser");
const { data: authSettings, error: authSettingsError } = await useFetch("/api/config/authLoad");
const alertsStore = useAlertsStore();
onMounted(() => {
  if (authSettingsError.value) {
    alertsStore.reportError("Could not load the sign-in providers", authSettingsError.value);
  }
});
const providers = computed(() =>
  ["ldap", "oidc", "oauth"].flatMap((kind) =>
    (authSettings.value?.[kind] ?? [])
      .filter((provider) => provider.uid)
      .map((provider) => ({ uid: provider.uid, label: provider.label, kind, enable: provider.enable })),
  ),
);
const enabledProviders = computed(() => providers.value.filter((provider) => provider.enable));
const selected = ref(roles.value[0]);

//

async function addUser() {
  try {
    await $fetch("/api/users/create", {
      method: "POST",
      body: {
        firstName: FirstName.value,
        lastName: LastName.value,
        email: Email.value,
        reset: Reset.value,
        confirm: Confirm.value,
        UserRoleId: RoleId.value,
        TimezoneName: TimezoneName.value,
        ...(newProviderUid.value
          ? {
              placeholder: {
                providerUid: newProviderUid.value,
                email: newPlaceholderEmail.value || Email.value,
              },
            }
          : { password: newPassword.value }),
      },
    });
    open.value = false;
    FirstName.value = "";
    LastName.value = "";
    Email.value = "";
    newPassword.value = "";
    newProviderUid.value = "";
    newPlaceholderEmail.value = "";
    refreshNuxtData("userTableAPI");
    notificationStore.addNotification({ type: "success", message: "User sucessfully created." });
  } catch (err) {
    open.value = false;
    notificationStore.addNotification({ type: "error", message: err.statusMessage });
  }
}

function identityLine(identity) {
  const providers = identity.providerLabels.length ? ` (${identity.providerLabels.join(", ")})` : "";
  const states = [
    identity.kind === "local" ? null : identity.bound ? "bound" : "unbound",
    identity.working ? "working" : "not working",
  ].filter(Boolean);
  return `${IDENTITY_KIND_LABELS[identity.kind] ?? identity.kind}${providers} - ${states.join(", ")}`;
}

function signInName(identity) {
  const kind = IDENTITY_KIND_LABELS[identity.kind] ?? identity.kind;
  const providerLabels = identity.providerLabels.join(", ");
  return providerLabels ? `The ${kind} sign-in through ${providerLabels}` : `The ${kind} sign-in`;
}

function shownTime(value) {
  return new Date(value).toLocaleString();
}

function addedSignInName(identity) {
  const kind = IDENTITY_KIND_LABELS[identity.kind] ?? identity.kind;
  return identity.providerLabels.length ? `${kind} (${identity.providerLabels.join(", ")})` : kind;
}

function addedSignInBinding(identity) {
  return identity.externalKey
    ? `connected to this account with the login ${identity.externalKey}`
    : "waiting for the first sign-in";
}

const resetPreviewShown = computed(() => resetPreview.value !== null && resetPreviewState.value === "done");

let latestResetPreview = 0;

async function loadResetPreview() {
  const identity = resettingIdentity.value;
  if (!identity) return;
  const request = ++latestResetPreview;
  resetPreviewState.value = "loading";
  resetRefusal.value = "";
  const keep = resetKeepIds.value.join(",");
  try {
    const preview = await $fetch(`/api/users/${editId.value}/identities/${identity.id}/reset`, {
      query: keep ? { keep } : {},
    });
    if (request !== latestResetPreview) return;
    resetPreview.value = preview;
    resetKeepable.value = preview.addedSinceBind.filter((added) => added.kind !== "local");
  } catch (error) {
    if (request !== latestResetPreview) return;
    resetPreview.value = null;
    resetRefusal.value = error?.data?.statusMessage || "Could not check what the reset will do.";
    resetKeepable.value = error?.data?.data?.keepable ?? [];
  }
  resetPreviewState.value = "done";
}

function openReset(identity) {
  resettingIdentity.value = identity;
  resetKeepIds.value = [];
  resetKeepable.value = [];
  resetPreview.value = null;
  loadResetPreview();
}

function closeReset() {
  latestResetPreview++;
  resettingIdentity.value = null;
  resetPreview.value = null;
  resetKeepable.value = [];
  resetRefusal.value = "";
  resetPreviewState.value = "idle";
}

function showResetChanged(message) {
  latestResetPreview++;
  resetPreview.value = null;
  resetKeepable.value = [];
  resetRefusal.value = message;
  resetPreviewState.value = "done";
}

async function postReset(accountId, identityId, preview) {
  try {
    return await $fetch(`/api/users/${accountId}/identities/${identityId}/reset`, {
      method: "POST",
      body: {
        keep: resetKeepIds.value,
        providerUid: preview.providerUid,
        externalKey: preview.externalKey,
        boundAt: preview.boundAt,
        addedSinceBind: preview.addedSinceBind.map(({ id, providerUid, externalKey }) => ({
          id,
          providerUid,
          externalKey,
        })),
      },
    });
  } catch (error) {
    if (error?.statusCode === 409) return { changed: true, message: error.data?.statusMessage };
    alertsStore.reportError("Could not reset the sign-in", error);
    return null;
  }
}

async function reloadSignIns(accountId) {
  try {
    const identities = await $fetch(`/api/users/${accountId}/identities`);
    if (editId.value === accountId) editIdentities.value = identities;
  } catch (error) {
    alertsStore.reportError("Could not reload the account's sign-ins", error);
  }
}

async function resetSignIn() {
  if (!resettingIdentity.value || !resetPreviewShown.value || resetBusy.value) return;
  resetBusy.value = true;
  const accountId = editId.value;
  const identity = resettingIdentity.value;
  const answer = await postReset(accountId, identity.id, resetPreview.value);
  if (answer?.signedOut) {
    location.assign("/");
    return;
  }
  resetBusy.value = false;
  if (answer?.changed) {
    if (resettingIdentity.value === identity) showResetChanged(answer.message);
    return;
  }
  if (resettingIdentity.value === identity) closeReset();
  if (!answer) return;
  notificationStore.addNotification({ type: "success", message: "The sign-in was reset." });
  refreshNuxtData("userTableAPI");
  await reloadSignIns(accountId);
}

async function removeSignIn() {
  if (!removingIdentity.value || removingBusy.value) return;
  removingBusy.value = true;
  const accountId = editId.value;
  const removing = removingIdentity.value;
  try {
    await $fetch(`/api/users/${accountId}/identities/${removing.id}`, { method: "DELETE" });
    if (editId.value === accountId) {
      editIdentities.value = editIdentities.value.filter((identity) => identity.id !== removing.id);
    }
    notificationStore.addNotification({ type: "success", message: "The sign-in was removed." });
    refreshNuxtData("userTableAPI");
  } catch (error) {
    alertsStore.reportError("Could not remove the sign-in", error);
  } finally {
    removingBusy.value = false;
    if (removingIdentity.value === removing) removingIdentity.value = null;
  }
}

async function deleteUser(UserId) {
  //  console.log(UserId);
  try {
    await $fetch("/api/users/delete", {
      method: "POST",
      body: { id: UserId },
    });
    location.reload();
  } catch (err) {
    errorObject.value = err;
    showErrorNotification.value = true;
    setTimeout(() => (showErrorNotification.value = false), 6000);
  }
}

async function editUser() {
  const accountId = editId.value;
  const attachment = { providerUid: attachProviderUid.value, email: attachEmail.value };
  const passwordSet = {
    email: newEmail.value,
    password: newReset.value,
    confirm: newConfirm.value,
    revokeAccess: deleteTokensOnReset.value,
  };
  try {
    await $fetch("/api/users/edit", {
      method: "PUT",
      body: {
        id: accountId,
        firstName: newFirstName.value,
        lastName: newLastName.value,
        email: newEmail.value,
        UserRoleId: newRoleId.value,
        timezone: editTimezoneName.value,
      },
    });
    if (attachment.providerUid) {
      await $fetch(`/api/users/${accountId}/identities`, {
        method: "POST",
        body: {
          providerUid: attachment.providerUid,
          ...(attachment.email ? { email: attachment.email } : {}),
        },
      });
      if (editId.value === accountId) {
        attachProviderUid.value = "";
        attachEmail.value = "";
      }
    }
    if (passwordSet.password && passwordSet.confirm && passwordSet.password === passwordSet.confirm) {
      console.log("updating PW for:", passwordSet.email);
      await $fetch("/api/auth/setPW", {
        method: "POST",
        body: {
          email: passwordSet.email,
          password: passwordSet.password,
          revokeAccess: passwordSet.revokeAccess,
        },
        headers: {
          "Content-Type": "application/json",
        },
      });
      console.log("The Password was updated successfully");
    } else if (passwordSet.password || passwordSet.confirm) {
      console.log("PassWord do not match or are empty");
    }
    open.value = false;
    location.reload();
  } catch (err) {
    errorObject.value = err;
    showErrorNotification.value = true;
    setTimeout(() => (showErrorNotification.value = false), 6000);
  }
}
</script>
