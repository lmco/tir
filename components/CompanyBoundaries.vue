<template>
  <div class="rounded-lg bg-white py-12 shadow-lg dark:bg-gray-800">
    <div class="px-4 sm:px-6 lg:px-8">
      <div class="sm:flex sm:items-center">
        <div class="sm:flex-auto">
          <h4
            v-if="get.length != 0"
            class="mt-4 text-xl font-bold tracking-tight text-gray-800 dark:text-white sm:text-2xl"
          >
            {{ get[0].name }}
          </h4>
          <h4 v-else class="mt-4 text-xl font-bold tracking-tight text-gray-800 dark:text-white sm:text-2xl">
            {{ companyTerm }}
          </h4>
          <h4 class="mt-1 text-lg text-gray-800 dark:text-white">
            Select your {{ companyTerm.toLowerCase() }} to view relevant {{ inflection.pluralize(boundaryTerm) }}.
          </h4>
        </div>
      </div>
      <div
        class="mx-auto my-5 grid grid-cols-1 gap-x-8 gap-y-16 border-t border-gray-500 lg:mx-0 lg:max-w-none lg:grid-cols-3"
      ></div>

      <!-- Breadcrumb -->
      <nav class="flex pb-5" aria-label="Breadcrumb" :inert="openingFavoriteTier">
        <ol role="list" class="flex items-center space-x-4">
          <li>
            <div>
              <a
                class="cursor-pointer text-gray-400 hover:text-gray-300 dark:text-gray-200 dark:hover:text-gray-500"
                @click="openTopLevel"
              >
                <HomeIcon class="size-5 shrink-0" aria-hidden="true" />
                <span class="sr-only">Home</span>
              </a>
            </div>
          </li>
          <!-- pages.slice(0, -1) -->
          <li v-for="page in pages" :key="page.name">
            <div class="flex items-center">
              <ChevronRightIcon class="size-5 shrink-0 text-gray-400 dark:text-gray-200" aria-hidden="true" />
              <a
                :href="'#'"
                class="ml-4 cursor-pointer text-sm font-medium text-gray-400 hover:text-gray-300 dark:text-gray-200 dark:hover:text-gray-500"
                @click="checkTier(page.tierId, page.name, page.parentId)"
                >{{ page.name }}</a
              >
            </div>
          </li>
        </ol>
      </nav>
      <CompanyRollupHeader :state="rollupState" @retry="retryRollup" />
      <div class="flex justify-between">
        <div class="flex items-center py-2 text-sm font-semibold text-gray-700 dark:text-white">
          <div class="flex items-center pl-0">
            <Square3Stack3DIcon class="mr-1 size-6 text-indigo-500" />
            {{ companyTerm }}
          </div>
          <div class="flex items-center pl-4">
            <ServerStackIcon class="mr-1 size-6 text-green-500" />
            {{ boundaryTerm }}
          </div>
        </div>
        <div v-show="currentUser.UserRole.name === 'User'" class="py-2">
          <button
            type="button"
            class="inline-flex items-center gap-x-1.5 rounded-md border border-indigo-500 px-3 py-1.5 text-sm font-semibold text-indigo-600 shadow-sm hover:bg-indigo-500 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:text-white"
            @click="[(addCompany = true), (edit = false), (companyName = null)]"
            :disabled="openingFavoriteTier"
          >
            <PlusIcon class="-ml-0.5 size-5 rounded-md" aria-hidden="true" />
            {{ companyTerm }}
          </button>
          <button
            type="button"
            class="ml-3 inline-flex items-center gap-x-1.5 rounded-md border border-green-500 px-3 py-1.5 text-sm font-semibold text-green-600 shadow-sm hover:bg-green-500 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:text-white"
            @click="[(addBoundary = true), (edit = false)]"
            :disabled="openingFavoriteTier"
          >
            <PlusIcon class="-ml-0.5 size-5 rounded-md" aria-hidden="true" />
            {{ boundaryTerm }}
          </button>
        </div>
      </div>

      <div class="rounded-lg border border-gray-400/20">
        <div class="flow-root">
          <div class="-mx-4 -my-2 sm:-mx-6 lg:-mx-8">
            <div class="inline-block min-w-full py-2 align-middle sm:px-6 lg:px-8">
              <table
                class="min-w-full divide-y divide-gray-400/20 dark:divide-gray-200/10"
                :inert="openingFavoriteTier"
                :aria-busy="openingFavoriteTier"
              >
                <thead>
                  <tr class="hover:bg-gray-300 dark:hover:bg-gray-900/50">
                    <th
                      scope="col"
                      class="w-16 px-3 py-3.5 text-left text-sm font-semibold text-gray-900 dark:text-white"
                    >
                      <a class="group inline-flex cursor-pointer" @click="sortTable('Type')">
                        Type
                        <span
                          class="invisible flex-none rounded text-gray-400 group-hover:visible group-focus:visible dark:text-white"
                        >
                          <ChevronUpDownIcon class="size-5" aria-hidden="true" />
                        </span>
                      </a>
                    </th>
                    <th scope="col" class="px-3 py-3.5 text-left text-sm font-semibold text-gray-900 dark:text-white">
                      <a class="group inline-flex cursor-pointer" @click="sortTable('Name')">
                        Name
                        <span
                          class="invisible ml-2 flex-none rounded text-gray-400 group-hover:visible group-focus:visible dark:text-white"
                        >
                          <ChevronUpDownIcon class="size-5" aria-hidden="true" />
                        </span>
                      </a>
                    </th>
                    <th scope="col" class="px-3 py-3.5 text-left text-sm font-semibold text-gray-900 dark:text-white">
                      <a class="group inline-flex cursor-pointer" @click="sortTable('Owner')">
                        Owner
                        <span
                          class="invisible ml-2 flex-none rounded text-gray-400 group-hover:visible group-focus:visible dark:text-white"
                        >
                          <ChevronUpDownIcon class="size-5" aria-hidden="true" />
                        </span>
                      </a>
                    </th>
                    <th scope="col" class="px-3 py-3.5 text-left text-sm font-semibold text-gray-900 dark:text-white">
                      <a class="group inline-flex cursor-pointer" @click="sortTable('Created')">
                        Created
                        <span
                          class="invisible ml-2 flex-none rounded text-gray-400 group-hover:visible group-focus:visible"
                        >
                          <ChevronUpDownIcon
                            class="invisible ml-2 size-5 flex-none rounded text-gray-400 group-hover:visible group-focus:visible dark:text-white"
                            aria-hidden="true"
                          />
                        </span>
                      </a>
                    </th>
                    <th scope="col" class="px-3 py-3.5 text-left text-sm font-semibold text-gray-900 dark:text-white">
                      <a class="group inline-flex cursor-pointer" @click="sortTable('Update')">
                        Last Update
                        <span
                          class="invisible ml-2 flex-none rounded text-gray-400 group-hover:visible group-focus:visible"
                        >
                          <ChevronUpDownIcon
                            class="invisible ml-2 size-5 flex-none rounded text-gray-400 group-hover:visible group-focus:visible dark:text-white"
                            aria-hidden="true"
                          />
                        </span>
                      </a>
                    </th>
                    <th scope="col" class="px-2 py-3.5">
                      <span class="sr-only">Favorite</span>
                    </th>
                    <th scope="col" class="relative py-3.5 pl-3 pr-0">
                      <span class="sr-only">Edit</span>
                    </th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-gray-400/20 dark:divide-gray-200/10">
                  <tr
                    v-for="item in tierList"
                    :key="item.email"
                    class="hover:bg-gray-300 dark:hover:bg-gray-900/50 sm:rounded-lg"
                    :class="{ 'cursor-pointer': mayOpen(item) }"
                    @click="openItem(item)"
                  >
                    <td
                      v-if="item.type === 'Company'"
                      class="whitespace-nowrap p-4 text-sm font-medium text-gray-900 dark:text-white"
                    >
                      <Square3Stack3DIcon class="size-6 text-indigo-500" />
                    </td>
                    <td
                      v-if="item.type === 'Boundary'"
                      class="whitespace-nowrap p-4 text-sm font-medium text-gray-900 dark:text-white"
                    >
                      <ServerStackIcon class="size-6 text-green-500" />
                    </td>
                    <td class="px-3 py-4 text-sm font-medium text-gray-900 dark:text-white">
                      <button
                        v-if="mayOpen(item)"
                        type="button"
                        class="whitespace-nowrap rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                        @click.stop="openItem(item)"
                      >
                        {{ item.name }}
                      </button>
                      <span v-else class="whitespace-nowrap">{{ item.name }}</span>
                      <CompanyRowCounts :rollup="rowRollup(item, rollupState)" />
                    </td>
                    <td
                      v-if="item.type === 'Company'"
                      class="whitespace-nowrap px-3 py-4 text-sm text-gray-500 dark:text-white"
                    >
                      {{ item.Tier_Users.find((o) => o.TierRoleId === 1).User.email }}
                    </td>
                    <td
                      v-if="item.type === 'Boundary'"
                      class="whitespace-nowrap px-3 py-4 text-sm text-gray-500 dark:text-white"
                    >
                      {{ item.Boundary_Users.find((o) => o.BoundaryRoleId === 1).User.email }}
                    </td>
                    <td class="whitespace-nowrap px-3 py-4 text-sm text-gray-500 dark:text-white">
                      {{ formatDate(item.creationDate) }}
                    </td>
                    <td class="whitespace-nowrap px-3 py-4 text-sm text-gray-500 dark:text-white">
                      {{ formatDate(item.lastUpdate) }}
                    </td>
                    <td class="whitespace-nowrap px-2 py-4">
                      <button
                        type="button"
                        :aria-pressed="isFavorite(item)"
                        :aria-label="
                          isFavorite(item) ? `Remove ${item.name} from favorites` : `Add ${item.name} to favorites`
                        "
                        class="text-gray-400 hover:text-yellow-400"
                        @click.stop="toggleFavorite(item)"
                      >
                        <StarIcon v-if="isFavorite(item)" class="h-5 w-5 fill-yellow-400 text-yellow-400" />
                        <StarIcon v-else class="h-5 w-5" />
                      </button>
                    </td>
                    <td class="relative whitespace-nowrap py-4 pl-3 pr-4 text-right text-sm sm:pr-0">
                      <Menu as="div" class="relative ml-auto">
                        <MenuButton
                          class="-m-2.5 block p-2.5 text-gray-800 hover:text-gray-500 dark:text-gray-100"
                          @click.stop=""
                        >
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
                                href="#"
                                :class="[
                                  active ? 'bg-gray-200 dark:bg-gray-700' : '',
                                  'block rounded-t-md px-3 py-1 text-sm leading-6 text-gray-500 dark:text-gray-100',
                                ]"
                                @click.stop="
                                  item.type === 'Boundary' ? editBoundaryMenu(item) : editCompanyMenu(item),
                                    (edit = true)
                                "
                                >Edit<span class="sr-only">, </span></a
                              >
                            </MenuItem>
                            <MenuItem v-if="mayOpenMembers(item)" v-slot="{ active }">
                              <a
                                href="#"
                                :class="[
                                  active ? 'bg-gray-200 dark:bg-gray-700' : '',
                                  'block px-3 py-1 text-sm leading-6 text-gray-500 dark:text-gray-100',
                                ]"
                                @click.stop="
                                  [
                                    (openMembers = true),
                                    (TierId = item.id),
                                    (nameProp = item.name),
                                    item.type === 'Boundary'
                                      ? ((entityType = 'Boundary'), (commonName = 'Boundary'))
                                      : ((entityType = 'Tier'), (commonName = 'Company')),
                                  ]
                                "
                                >Manage Members<span class="sr-only">, </span></a
                              >
                            </MenuItem>
                            <MenuItem v-if="item.type === 'Boundary' && item.myRoleId" v-slot="{ active }">
                              <NuxtLink
                                :to="`/company-boundary/compare?target=${item.id}`"
                                :class="[
                                  active ? 'bg-gray-200 dark:bg-gray-700' : '',
                                  'block px-3 py-1 text-sm leading-6 text-gray-500 dark:text-gray-100',
                                ]"
                                @click.stop
                                >Compare<span class="sr-only">, {{ item.name }}</span></NuxtLink
                              >
                            </MenuItem>
                            <MenuItem v-if="canDelete(item)" v-slot="{ active }">
                              <a
                                href="#"
                                :class="[
                                  active ? 'bg-gray-200 dark:bg-gray-700' : '',
                                  'block rounded-b-md px-3 py-1 text-sm leading-6 text-gray-500 dark:text-gray-100',
                                ]"
                                @click.stop="
                                  [
                                    (openAlert = true),
                                    (errorName = item.name),
                                    (deleteId = item.id),
                                    (deleteType = item.type),
                                  ]
                                "
                                >Delete<span class="sr-only">, </span></a
                              >
                            </MenuItem>
                          </MenuItems>
                        </transition>
                      </Menu>
                      <!-- Delete Company Alert-->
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
                                        class="text-base font-semibold leading-6 text-gray-800 dark:text-gray-100"
                                      >
                                        Delete {{ errorName }}?</DialogTitle
                                      >
                                      <div class="mt-2">
                                        <p class="text-sm text-gray-600 dark:text-gray-300">
                                          Are you sure you want to delete this
                                          {{ deleteType === "Boundary" ? boundaryTerm : companyTerm }}? All of your data
                                          will be removed from our servers. This action cannot be undone.
                                        </p>
                                      </div>
                                    </div>
                                  </div>
                                  <div class="mt-5 sm:mt-4 sm:flex sm:flex-row-reverse">
                                    <button
                                      type="button"
                                      class="inline-flex w-full justify-center rounded-md bg-red-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-red-500 sm:ml-3 sm:w-auto"
                                      @click="
                                        [
                                          (openAlert = false),
                                          deleteType === 'Boundary'
                                            ? removeBoundary(deleteId)
                                            : removeCompany(deleteId),
                                        ]
                                      "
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
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
      <!-- Add/Edit Company Slide-over-->
      <TransitionRoot as="template" :show="addCompany">
        <Dialog as="div" class="relative z-10" @close="addCompany = false">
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
                      @submit.prevent="edit ? updateEditDetails() : createCompany()"
                    >
                      <div class="h-0 flex-1 overflow-y-auto">
                        <div class="bg-indigo-700 px-4 py-6 sm:px-6">
                          <div class="flex items-center justify-between">
                            <DialogTitle v-if="edit" class="text-base font-semibold leading-6 text-white">
                              Edit {{ companyTerm }}</DialogTitle
                            >
                            <DialogTitle v-else class="text-base font-semibold leading-6 text-white">
                              Add {{ companyTerm }}</DialogTitle
                            >
                            <div class="ml-3 flex h-7 items-center">
                              <button
                                type="button"
                                class="relative rounded-md bg-indigo-700 text-indigo-200 hover:text-white focus:outline-none focus:ring-2 focus:ring-white"
                                @click="addCompany = false"
                              >
                                <span class="absolute -inset-2.5" />
                                <span class="sr-only">Close panel</span>
                                <XMarkIcon class="size-6" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                          <div class="mt-1">
                            <p v-if="edit" class="text-sm text-indigo-300">
                              Edit your {{ companyTerm }} and save changes.
                            </p>
                            <p v-else class="text-sm text-indigo-300">Enter a name for your {{ companyTerm }}</p>
                          </div>
                        </div>
                        <div class="flex flex-1 flex-col justify-between">
                          <div class="divide-y divide-gray-200 px-4 sm:px-6">
                            <div class="space-y-6 pb-5 pt-6">
                              <div>
                                <label
                                  for="project-name"
                                  class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
                                >
                                  {{ companyTerm }} Name
                                </label>
                                <div class="mt-2">
                                  <input
                                    v-if="edit"
                                    id="project-name"
                                    v-model="editCompanyName"
                                    required
                                    type="text"
                                    name="project-name"
                                    class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                  />
                                  <input
                                    v-else
                                    id="project-name"
                                    v-model="companyName"
                                    required
                                    type="text"
                                    name="project-name"
                                    class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                  />
                                </div>
                              </div>
                              <div v-if="edit && editCompanyMayInherit" class="relative flex items-start">
                                <div class="flex h-6 items-center">
                                  <input
                                    id="company-inherit-roles"
                                    v-model="editCompanyInherit"
                                    aria-describedby="company-inherit-roles-description"
                                    name="company-inherit-roles"
                                    type="checkbox"
                                    class="size-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-600"
                                  />
                                </div>
                                <div class="ml-3 text-sm leading-6">
                                  <label for="company-inherit-roles" class="font-medium text-gray-800 dark:text-white"
                                    >Inherit roles from its parent {{ companyTerm.toLowerCase() }}</label
                                  >
                                  <p id="company-inherit-roles-description" class="text-gray-400">
                                    Members of the parent {{ companyTerm.toLowerCase() }} get their role on this
                                    {{ companyTerm.toLowerCase() }}. A parent Owner gets Co-owner.
                                  </p>
                                </div>
                              </div>
                              <!-- Current Member List -->
                            </div>
                          </div>
                        </div>
                      </div>
                      <div class="flex shrink-0 justify-end p-4">
                        <button
                          type="button"
                          class="rounded-md bg-white px-3 py-2 text-sm font-semibold text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 hover:bg-gray-50"
                          @click="addCompany = false"
                        >
                          Cancel
                        </button>
                        <button
                          v-if="edit"
                          type="submit"
                          class="ml-4 inline-flex justify-center rounded-md bg-indigo-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                        >
                          Save
                        </button>
                        <button
                          v-else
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

      <!--Add/Edit Boundary-->
      <TransitionRoot as="template" :show="addBoundary">
        <Dialog as="div" class="relative z-10" @close="addBoundary = false">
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
                      @submit.prevent="edit ? confirmSelection() : createBoundary(boundaryData)"
                    >
                      <div class="h-0 flex-1 overflow-y-auto">
                        <div class="bg-indigo-700 px-4 py-6 sm:px-6">
                          <div class="flex items-center justify-between">
                            <DialogTitle v-if="edit === true" class="text-base font-semibold leading-6 text-white">
                              Edit {{ boundaryTerm }}
                            </DialogTitle>
                            <DialogTitle v-else class="text-base font-semibold leading-6 text-white"
                              >New {{ boundaryTerm }}
                            </DialogTitle>
                            <div class="ml-3 flex h-7 items-center">
                              <button
                                type="button"
                                class="relative rounded-md bg-indigo-700 text-indigo-200 hover:text-white focus:outline-none focus:ring-2 focus:ring-white"
                                @click="addBoundary = false"
                              >
                                <span class="absolute -inset-2.5" />
                                <span class="sr-only">Close panel</span>
                                <XMarkIcon class="size-6" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                          <div class="mt-1">
                            <p v-if="edit" class="text-sm text-indigo-300">
                              Edit and save changes to your {{ boundaryTerm }} below.
                            </p>
                            <p v-else class="text-sm text-indigo-300">
                              Get started by filling in the information below to create your new
                              {{ boundaryTerm.toLowerCase() }}.
                            </p>
                          </div>
                        </div>
                        <div class="flex flex-1 flex-col justify-between">
                          <div class="divide-y divide-gray-200 px-4 sm:px-6">
                            <div class="space-y-6 pb-5 pt-6">
                              <div>
                                <label
                                  for="project-name"
                                  class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
                                  >{{ boundaryTerm }} name</label
                                >
                                <div class="mt-2">
                                  <input
                                    v-if="edit === true"
                                    id="project-name"
                                    v-model="newName"
                                    required
                                    type="text"
                                    name="project-name"
                                    class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                  />
                                  <input
                                    v-else
                                    id="project-name"
                                    v-model="info"
                                    required
                                    type="text"
                                    name="project-name"
                                    class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                  />
                                </div>
                              </div>
                            </div>
                            <div class="py-4">
                              <Listbox v-if="edit != true" v-model="base" as="div">
                                <ListboxLabel class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
                                  >STIG Baseline
                                </ListboxLabel>
                                <div class="relative mt-2">
                                  <ListboxButton
                                    class="relative w-full cursor-default rounded-md bg-white py-1.5 pl-3 pr-10 text-left text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:text-sm sm:leading-6"
                                  >
                                    <span class="inline-flex w-full truncate">
                                      <span class="truncate text-xs">{{ libraryLabel(base) }}</span>
                                      <!-- <span class="ml-2 truncate text-gray-500">{{ base.date }}</span> -->
                                    </span>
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
                                      class="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-md bg-white py-1 text-base shadow-lg ring-1 ring-black/5 focus:outline-none sm:text-sm"
                                    >
                                      <ListboxOption
                                        v-for="file in sortedStigLibrary"
                                        :key="file.id"
                                        v-slot="{ active, selected }"
                                        as="template"
                                        :value="file"
                                      >
                                        <li
                                          :class="[
                                            active ? 'bg-indigo-600 text-white' : 'text-gray-900',
                                            'relative cursor-default select-none py-2 pl-3 pr-9',
                                          ]"
                                        >
                                          <div class="flex">
                                            <span
                                              :class="[selected ? 'font-semibold' : 'font-normal', 'truncate text-xs']"
                                              >{{ libraryLabel(file) }}</span
                                            >
                                            <!-- <span :class="[active ? 'text-indigo-200' : 'text-gray-500', 'ml-2 truncate']">{{ file.date }}</span> -->
                                          </div>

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
                              <!-- Edit View -->
                              <Listbox v-else v-model="editBase" as="div">
                                <ListboxLabel class="block text-sm font-medium leading-6 text-gray-800 dark:text-white"
                                  >STIG Baseline
                                </ListboxLabel>
                                <div class="relative mt-2">
                                  <ListboxButton
                                    class="relative w-full cursor-default rounded-md bg-white py-1.5 pl-3 pr-10 text-left text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:text-sm sm:leading-6"
                                  >
                                    <span class="inline-flex w-full truncate">
                                      <span class="truncate text-xs">{{ libraryLabel(editBase) }}</span>
                                      <!-- <span class="ml-2 truncate text-gray-500">{{ base.date }}</span> -->
                                    </span>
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
                                      class="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-md bg-white py-1 text-base shadow-lg ring-1 ring-black/5 focus:outline-none sm:text-sm"
                                    >
                                      <ListboxOption
                                        v-for="file in sortedStigLibrary"
                                        :key="file.id"
                                        v-slot="{ active, selected }"
                                        as="template"
                                        :value="file"
                                      >
                                        <li
                                          :class="[
                                            active ? 'bg-indigo-600 text-white' : 'text-gray-900',
                                            'relative cursor-default select-none py-2 pl-3 pr-9',
                                          ]"
                                        >
                                          <div class="flex">
                                            <span
                                              :class="[selected ? 'font-semibold' : 'font-normal', 'truncate text-xs']"
                                              >{{ libraryLabel(file) }}</span
                                            >
                                            <!-- <span :class="[active ? 'text-indigo-200' : 'text-gray-500', 'ml-2 truncate']">{{ file.date }}</span> -->
                                          </div>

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

                              <!-- RMF Versions  box -->
                              <br />
                              <Listbox v-if="edit != true" v-model="policyDoc" as="div">
                                <ListboxLabel class="block text-sm font-medium leading-6 text-black dark:text-white"
                                  >RMF Versions</ListboxLabel
                                >
                                <div class="relative mt-2">
                                  <ListboxButton
                                    class="relative w-full cursor-default rounded-md bg-white py-1.5 pl-3 pr-10 text-left text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:text-sm sm:leading-6"
                                  >
                                    <span class="inline-flex w-full truncate">
                                      <span class="truncate text-xs">{{ policyDoc.title }}</span>
                                      <!-- <span class="text-xs truncate"> Classified </span> -->
                                      <!-- <span class="ml-2 truncate text-gray-500">{{ base.date }}</span> -->
                                    </span>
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
                                      class="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-md bg-white py-1 text-base shadow-lg ring-1 ring-black/5 focus:outline-none sm:text-sm"
                                    >
                                      <ListboxOption
                                        v-for="item in rmfLibrary"
                                        :key="item.title"
                                        v-slot="{ active, selected }"
                                        as="template"
                                        :value="item"
                                      >
                                        <li
                                          :class="[
                                            active ? 'bg-indigo-600 text-white' : 'text-gray-900',
                                            'relative cursor-default select-none py-2 pl-3 pr-9',
                                          ]"
                                        >
                                          <div class="flex">
                                            <span
                                              :class="[selected ? 'font-semibold' : 'font-normal', 'truncate text-xs']"
                                              >{{ item.title }}</span
                                            >
                                            <!-- <span :class="[active ? 'text-indigo-200' : 'text-gray-500', 'ml-2 truncate']">{{ file.date }}</span> -->
                                          </div>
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
                              <!-- for it to show if edit is true -->
                              <Listbox v-else v-model="editPolicyDoc" as="div">
                                <ListboxLabel class="block text-sm font-medium leading-6 text-black dark:text-white"
                                  >RMF Versions</ListboxLabel
                                >
                                <div class="relative mt-2">
                                  <ListboxButton
                                    class="relative w-full cursor-default rounded-md bg-white py-1.5 pl-3 pr-10 text-left text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:text-sm sm:leading-6"
                                  >
                                    <span class="inline-flex w-full truncate">
                                      <span class="truncate text-xs">{{
                                        editPolicyDoc?.title ?? "Select an RMF version"
                                      }}</span>
                                      <!-- <span class="text-xs truncate"> Classified </span> -->
                                      <!-- <span class="ml-2 truncate text-gray-500">{{ base.date }}</span> -->
                                    </span>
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
                                      class="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-md bg-white py-1 text-base shadow-lg ring-1 ring-black/5 focus:outline-none sm:text-sm"
                                    >
                                      <ListboxOption
                                        v-for="item in rmfLibrary"
                                        :key="item.version"
                                        v-slot="{ active, selected }"
                                        as="template"
                                        :value="item"
                                      >
                                        <li
                                          :class="[
                                            active ? 'bg-indigo-600 text-white' : 'text-gray-900',
                                            'relative cursor-default select-none py-2 pl-3 pr-9',
                                          ]"
                                        >
                                          <div class="flex">
                                            <span
                                              :class="[selected ? 'font-semibold' : 'font-normal', 'truncate text-xs']"
                                              >{{ item.title }}</span
                                            >
                                            <!-- <span :class="[active ? 'text-indigo-200' : 'text-gray-500', 'ml-2 truncate']">{{ file.date }}</span> -->
                                          </div>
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

                              <!-- new classification box -->
                              <br />
                              <hr class="divide-y divide-gray-200 px-4 sm:px-6" />
                              <br />
                              <Listbox v-if="edit != true" v-model="classification" as="div">
                                <ListboxLabel class="block text-sm font-medium leading-6 text-black dark:text-white"
                                  >Classification</ListboxLabel
                                >
                                <div class="relative mt-2">
                                  <ListboxButton
                                    class="relative w-full cursor-default rounded-md bg-white py-1.5 pl-3 pr-10 text-left text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:text-sm sm:leading-6"
                                  >
                                    <span class="inline-flex w-full truncate">
                                      <span class="truncate text-xs">{{ classification.name }}</span>
                                    </span>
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
                                      class="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-md bg-white py-1 text-base shadow-lg ring-1 ring-black/5 focus:outline-none sm:text-sm"
                                    >
                                      <ListboxOption
                                        v-for="item in classLibrary"
                                        :key="item.id"
                                        v-slot="{ active, selected }"
                                        as="template"
                                        :value="item"
                                      >
                                        <li
                                          :class="[
                                            active ? 'bg-indigo-600 text-white' : 'text-gray-900',
                                            'relative cursor-default select-none py-2 pl-3 pr-9',
                                          ]"
                                        >
                                          <div class="flex">
                                            <span
                                              :class="[selected ? 'font-semibold' : 'font-normal', 'truncate text-xs']"
                                              >{{ item.name }}</span
                                            >
                                          </div>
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
                              <!-- show if classfification needs to be dit -->
                              <Listbox v-else v-model="editClassification" as="div">
                                <ListboxLabel class="block text-sm font-medium leading-6 text-black dark:text-white"
                                  >Classification</ListboxLabel
                                >
                                <div class="relative mt-2">
                                  <ListboxButton
                                    class="relative w-full cursor-default rounded-md bg-white py-1.5 pl-3 pr-10 text-left text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:text-sm sm:leading-6"
                                  >
                                    <span class="inline-flex w-full truncate">
                                      <span class="truncate text-xs">{{ editClassification.name }}</span>
                                    </span>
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
                                      class="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-md bg-white py-1 text-base shadow-lg ring-1 ring-black/5 focus:outline-none sm:text-sm"
                                    >
                                      <ListboxOption
                                        v-for="item in classLibrary"
                                        :key="item.id"
                                        v-slot="{ active, selected }"
                                        as="template"
                                        :value="item"
                                      >
                                        <li
                                          :class="[
                                            active ? 'bg-indigo-600 text-white' : 'text-gray-900',
                                            'relative cursor-default select-none py-2 pl-3 pr-9',
                                          ]"
                                        >
                                          <div class="flex">
                                            <span
                                              :class="[selected ? 'font-semibold' : 'font-normal', 'truncate text-xs']"
                                              >{{ item.name }}</span
                                            >
                                            <!-- <span :class="[active ? 'text-indigo-200' : 'text-gray-500', 'ml-2 truncate']">{{ file.date }}</span> -->
                                          </div>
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
                              <!-- Caveat Free Textfield -->
                              <br />
                              <div>
                                <label
                                  for="project-name"
                                  class="block text-sm font-medium leading-6 text-black dark:text-white"
                                  >Caveat</label
                                >
                                <div class="mt-2">
                                  <input
                                    v-if="edit === true"
                                    id="project-name"
                                    v-model="newCaveat"
                                    type="text"
                                    caveatField="project-name"
                                    class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                  />
                                  <input
                                    v-else
                                    id="project-name"
                                    v-model="cav"
                                    type="text"
                                    caveatField="project-name"
                                    class="block w-full rounded-md border-0 py-1.5 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 sm:text-sm sm:leading-6"
                                  />
                                </div>
                              </div>
                              <div v-if="edit && editMayInherit" class="relative mt-6 flex items-start">
                                <div class="flex h-6 items-center">
                                  <input
                                    id="inherit-roles"
                                    v-model="editInherit"
                                    aria-describedby="inherit-roles-description"
                                    name="inherit-roles"
                                    type="checkbox"
                                    class="size-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-600"
                                  />
                                </div>
                                <div class="ml-3 text-sm leading-6">
                                  <label for="inherit-roles" class="font-medium text-gray-800 dark:text-white"
                                    >Inherit roles from its {{ companyTerm.toLowerCase() }}</label
                                  >
                                  <p id="inherit-roles-description" class="text-gray-400">
                                    {{ companyTerm }} members get their {{ companyTerm.toLowerCase() }} role on this
                                    {{ boundaryTerm.toLowerCase() }}. A {{ companyTerm.toLowerCase() }} Owner gets
                                    Co-owner.
                                  </p>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                      <div class="flex shrink-0 justify-end p-4">
                        <button
                          type="button"
                          class="rounded-md bg-white px-3 py-2 text-sm font-semibold text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 hover:bg-gray-50"
                          @click="addBoundary = false"
                        >
                          Cancel
                        </button>
                        <button
                          v-if="edit != true"
                          type="submit"
                          class="ml-4 inline-flex justify-center rounded-md bg-indigo-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                          @click="[updateDetails(), (addBoundary = false)]"
                        >
                          Save
                        </button>
                        <button
                          v-else
                          type="submit"
                          class="ml-4 inline-flex justify-center rounded-md bg-indigo-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                          @click="[updateBoundaryEditDetails()]"
                        >
                          Save Changes
                        </button>
                      </div>
                    </form>
                  </DialogPanel>
                </TransitionChild>
              </div>
            </div>
          </div>
          <TransitionRoot as="template" :show="openConfirmation">
            <Dialog as="div" class="relative z-10" @close="openConfirmation = false">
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
                      class="relative overflow-hidden rounded-lg bg-gray-100 text-left shadow-xl transition-all dark:bg-gray-900"
                    >
                      <div>
                        <div class="px-8 py-6 text-center">
                          <DialogTitle as="h3" class="text-lg font-bold leading-6 text-black dark:text-white"
                            >Confirm STIG Baseline Changes
                          </DialogTitle>
                          <div class="mt-4 rounded-lg bg-gray-100/5 p-4">
                            <p class="flex justify-center text-base font-semibold text-gray-600 dark:text-white">
                              {{ libraryLabel(originalStigLibrary) }}
                              <ArrowLongRightIcon class="mx-4 size-7 text-gray-600 dark:text-white" />
                              {{ libraryLabel(editBase) }}
                            </p>
                          </div>
                        </div>
                      </div>
                      <!-- Confirm/Cancel Buttons -->
                      <div class="flex w-full justify-center gap-4 bg-gray-100/5 py-4">
                        <button
                          type="button"
                          class="inline-flex w-24 justify-center rounded-md border border-white/50 bg-indigo-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                          @click="[userConfirm(), (openConfirmation = false)]"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          class="inline-flex w-24 justify-center rounded-md border border-white/50 bg-red-700 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-red-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                          @click="openConfirmation = false"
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
          <TransitionRoot as="template" :show="showWarnings">
            <Dialog as="div" class="relative z-10" @close="showWarnings = false">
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
                <div class="flex min-h-full items-center justify-center p-4 text-center">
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
                      class="relative overflow-hidden rounded-lg bg-white px-6 pb-4 pt-5 text-left shadow-xl transition-all dark:bg-gray-900 sm:w-full sm:max-w-4xl"
                    >
                      <div class="mb-4 flex items-center justify-between">
                        <DialogTitle class="text-lg font-semibold text-gray-900 dark:text-white"
                          >STIG Baseline Migration Warning</DialogTitle
                        >

                        <button
                          class="text-gray-500 hover:text-gray-700 dark:hover:text-white"
                          @click="showWarnings = false"
                        >
                          <XMarkIcon class="size-6" />
                        </button>
                      </div>
                      <div class="my-2">
                        <p class="text-sm text-gray-500 dark:text-gray-300">
                          The following STIGs are not present in the target STIG Baseline. Please review this list
                          carefully. If you proceed with the migration, data for these STIGs will be lost. You may
                          Cancel the migration or Continue, acknowledging this potential data loss.
                        </p>
                      </div>

                      <div class="max-h-96 overflow-y-auto">
                        <table class="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                          <thead>
                            <tr>
                              <th class="px-2 py-1 text-left text-sm font-medium text-gray-700 dark:text-gray-300">
                                STIG ID
                              </th>
                              <th class="px-2 py-1 text-left text-sm font-medium text-gray-700 dark:text-gray-300">
                                Version
                              </th>
                              <th class="px-2 py-1 text-left text-sm font-medium text-gray-700 dark:text-gray-300">
                                Message
                              </th>
                            </tr>
                          </thead>
                          <tbody class="divide-y divide-gray-200 dark:divide-gray-700">
                            <tr v-for="(w, idx) in warnings" :key="idx">
                              <td class="px-2 py-1 text-sm text-gray-600 dark:text-gray-300">
                                {{ w.stigid }}
                              </td>
                              <td class="px-2 py-1 text-sm text-gray-600 dark:text-gray-300">{{ w.version }}</td>
                              <td class="px-2 py-1 text-sm text-gray-600 dark:text-gray-300">
                                STIG not found in new baseline.
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                      <div class="mb-3 mt-4 flex justify-end gap-2">
                        <button
                          class="rounded-md bg-red-500 px-3 py-1 text-sm font-medium text-white hover:bg-red-600"
                          @click="showWarnings = false"
                        >
                          Cancel
                        </button>
                        <button
                          class="rounded-md bg-indigo-500 px-3 py-1 text-sm font-medium text-white hover:bg-indigo-600"
                          @click="warningConfirm"
                        >
                          Continue
                        </button>
                      </div>
                    </DialogPanel>
                  </TransitionChild>
                </div>
              </div>
            </Dialog>
          </TransitionRoot>
        </Dialog>
      </TransitionRoot>
    </div>
  </div>
  <LoadingNotification v-if="loading" :show="loading" :msg="loadingMsg" @show="loading = false" />
  <Members
    v-if="openMembers"
    :open-members="openMembers"
    :entity-id="TierId"
    :entity-type="entityType"
    :common-name="commonName"
    :name-prop="nameProp"
    @open-close="openMembers = false"
  />
  <ErrorNotification
    v-if="showErrorNotification"
    :show="showErrorNotification"
    :error="errorObject"
    @show="showErrorNotification = false"
  />
</template>

<script setup lang="ts">
import {
  PlusIcon,
  EllipsisVerticalIcon,
  ChevronRightIcon,
  HomeIcon,
  CheckIcon,
  ChevronUpDownIcon,
  StarIcon,
} from "@heroicons/vue/20/solid";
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
  ArrowLongRightIcon,
  ServerStackIcon,
  Square3Stack3DIcon,
} from "@heroicons/vue/24/outline";
import { storeToRefs } from "pinia";
import inflection from "inflection";
import { DateTime } from "luxon";
import { useBreadcrumbStore } from "~~/stores/Breadcrumb";
import { useAlertsStore } from "~/stores/AlertsStore";
import { useAliasStore } from "~/stores/AliasStorage";
import { useNotificationStore } from "~/stores/NotificationStore";
import { compareInstantsUnreadableLast } from "~/utils/instantSort";
import { mayOpenRow, ROLLUP_FAILED, rowRollup } from "~/utils/companyRollupView";
import type { CompanyRollup } from "~/types/boundarySummary";
const notificationStore = useNotificationStore();
const MIGRATION_SUMMARY_TIMEOUT_MS = 15000;
const aliasStore = useAliasStore();
const route = useRoute();
const router = useRouter();
const favoriteTierId = route.query.favoriteTierId;
const openingFavoriteTier = ref(Boolean(favoriteTierId));
const showErrorNotification = ref(false);
const errorObject = ref();
const errorName = ref("");
const addCompany = ref(false);
const addBoundary = ref(false);
const openAlert = ref(false);
const companyName = ref();
const editCompanyName = ref(companyName);
const deleteId = ref();
const deleteType = ref();
const edit = ref(false);
const openMembers = ref(false);
const TierId = ref(0);
const nameProp = ref("");
const entityType = ref("");
const commonName = ref("");
const editId = ref();
const loadingMsg = ref("");
const store = useBreadcrumbStore();
const { pages } = storeToRefs(store);
const { tierId } = storeToRefs(store);
pages.value.length = pagePosition(tierId.value) + 1;
const companyDetails = {
  id: tierId,
};
const alertsStore = useAlertsStore();
const { rollupState, loadRollup } = useCompanyRollup(
  tierId,
  (id) => $fetch<CompanyRollup>(`/api/tiers/${id}/rollup`),
  (error) => alertsStore.reportError(ROLLUP_FAILED, error),
);
onMounted(loadRollup);

const boundaryTerm = aliasStore.BoundaryAlias;
const companyTerm = aliasStore.CompanyAlias;
const favorites = ref();

let isUnmounted = false;

onBeforeUnmount(() => {
  isUnmounted = true;
});

let isLeavingRoute = false;

onBeforeRouteLeave(() => {
  isLeavingRoute = true;
});

let latestFavoritesRequest = 0;
const loadFavorites = async () => {
  const request = ++latestFavoritesRequest;
  const response = await $fetch("/api/favorites/list");
  if (request === latestFavoritesRequest) {
    favorites.value = response;
  }
};

onMounted(async () => {
  try {
    await loadFavorites();
  } catch (err) {
    errorObject.value = err;
    showErrorNotification.value = true;
    setTimeout(() => (showErrorNotification.value = false), 6000);
  }

  if (favoriteTierId) {
    try {
      const opened = await loadFavoriteTier(Number(favoriteTierId));

      if (opened && !isUnmounted && !isLeavingRoute && route.query.favoriteTierId === favoriteTierId) {
        const query = { ...route.query };
        delete query.favoriteTierId;

        await router.replace({ path: route.path, query, hash: route.hash });
      }
    } finally {
      openingFavoriteTier.value = false;
    }
  }
});

const isFavorite = (item) => {
  if (!favorites.value) {
    return false;
  }

  if (item.type === "Company") {
    return favorites.value.FavoriteTiers.some((tier) => tier.id === item.id);
  }

  return favorites.value.FavoriteBoundaries.some((boundary) => boundary.id === item.id);
};

const warnings = ref([]);
const showWarnings = ref(false);

const { data: currentUser } = await useFetch("/api/auth/currentUser");

const OWNER_ROLE_ID = 1;
const CO_OWNER_ROLE_ID = 2;

const canDelete = (item) => {
  if (!currentUser.value) return false;
  if (currentUser.value.UserRole?.name === "Admin") return true;
  const myRoleId =
    item.type === "Company"
      ? item.Tier_Users.find((o) => o.UserId === currentUser.value.id)?.TierRoleId
      : item.Boundary_Users.find((o) => o.UserId === currentUser.value.id)?.BoundaryRoleId;
  return myRoleId === OWNER_ROLE_ID;
};

const mayOpenMembers = (item: { myRoleId?: number | null }) =>
  currentUser.value?.UserRole?.name === "Admin" || Boolean(item.myRoleId);

const mayOpen = (item) =>
  mayOpenRow(item, rollupState.value, {
    isAdmin: currentUser.value?.UserRole?.name === "Admin",
    atTopLevel: tierId.value === null,
  });

function openItem(item) {
  if (!mayOpen(item)) return;
  if (item.type === "Company") return checkTier(item.id, item.name, item.parentId);
  return viewBoundary(item);
}

const mayChangeInheritance = (item: { myRoleId: number | null }) =>
  currentUser.value?.UserRole?.name === "Admin" ||
  item.myRoleId === OWNER_ROLE_ID ||
  item.myRoleId === CO_OWNER_ROLE_ID;

const { data: companyList } = await useFetch("/api/tiers/list", {
  method: "POST",
  body: {
    parentId: tierId.value,
  },
  key: "tierListAPI",
});
const { data: boundaryList } = await useFetch("/api/boundaries/list", {
  method: "POST",
  body: {
    TierId: tierId,
  },
  key: "boundaryListAPI",
});
const tierList = ref([]);
for (let i = 0; i < companyList.value.length; i++) {
  companyList.value[i].type = "Company";
  tierList.value.push(companyList.value[i]);
}
for (let i = 0; i < boundaryList.value.length; i++) {
  boundaryList.value[i].type = "Boundary";
  tierList.value.push(boundaryList.value[i]);
}

const toggleFavorite = async (item) => {
  try {
    if (isFavorite(item)) {
      if (item.type === "Company") {
        await $fetch(`/api/favorites/tiers/${item.id}`, {
          method: "DELETE",
        });
      } else {
        await $fetch(`/api/favorites/boundaries/${item.id}`, {
          method: "DELETE",
        });
      }
    } else if (item.type === "Company") {
      await $fetch(`/api/favorites/tiers/${item.id}`, {
        method: "POST",
      });
    } else {
      await $fetch(`/api/favorites/boundaries/${item.id}`, {
        method: "POST",
      });
    }

    await loadFavorites();
  } catch (error) {
    errorObject.value = error;
    showErrorNotification.value = true;

    setTimeout(() => {
      showErrorNotification.value = false;
    }, 6000);
  }
};

const { data: get } = await useFetch("/api/tiers/get", {
  method: "POST",
  body: companyDetails,
});

function addBreadcrumb(pageInfo) {
  store.addBreadcrumb(pageInfo);
}

function deleteBreadcrumb(parentId) {
  store.deleteBreadcrumb(parentId);
}

async function checkTier(id, companyName, parentId) {
  try {
    const nextCompany = await $fetch("/api/tiers/list", {
      method: "POST",
      body: { parentId: id },
    });

    await $fetch("/api/tiers/get", {
      method: "POST",
      body: { id },
    });

    const nextBoundary = await $fetch("/api/boundaries/list", {
      method: "POST",
      body: { TierId: id },
    });
    tierList.value.length = 0;
    for (let i = 0; i < nextCompany.length; i++) {
      nextCompany[i].type = "Company";
      tierList.value.push(nextCompany[i]);
    }
    for (let i = 0; i < nextBoundary.length; i++) {
      nextBoundary[i].type = "Boundary";
      tierList.value.push(nextBoundary[i]);
    }
    uniqueCompany(id, companyName, parentId);
    pages.value.length = pagePosition(id) + 1;

    if (id === tierId.value) loadRollup();
    tierId.value = id;
  } catch (error) {
    errorObject.value = error;
    showErrorNotification.value = true;
    setTimeout(() => (showErrorNotification.value = false), 6000);
  }
}

async function retryRollup() {
  try {
    await updateList(tierId.value);
  } catch (error) {
    errorObject.value = error;
    showErrorNotification.value = true;
    setTimeout(() => (showErrorNotification.value = false), 6000);
  }
}

async function openTopLevel() {
  try {
    await updateList(null);
    pages.value.length = 0;
    tierId.value = null;
  } catch (error) {
    errorObject.value = error;
    showErrorNotification.value = true;
    setTimeout(() => (showErrorNotification.value = false), 6000);
  }
}

async function loadFavoriteTier(id) {
  try {
    const breadcrumbPages = [];
    let currentTierId = id;

    while (currentTierId !== null) {
      const tier = await $fetch("/api/tiers/get", {
        method: "POST",
        body: {
          id: currentTierId,
        },
      });

      if (!tier?.length) {
        throw new Error("This favorite or one of its parent companies no longer exists.");
      }

      const company = tier[0];

      breadcrumbPages.unshift({
        name: company.name,
        tierId: company.id,
        parentId: company.parentId,
      });

      currentTierId = company.parentId;
    }
    if (isUnmounted) return false;

    await updateList(id);

    if (isUnmounted) return false;

    pages.value.length = 0;
    for (const page of breadcrumbPages) {
      addBreadcrumb(page);
    }
    tierId.value = id;
    return true;
  } catch (error) {
    if (isUnmounted) return false;

    errorObject.value = error;
    showErrorNotification.value = true;
    setTimeout(() => (showErrorNotification.value = false), 6000);
    return false;
  }
}

async function viewBoundary(boundary) {
  try {
    await $fetch("/api/boundaries/summary", {
      method: "GET",
      query: { BoundaryId: boundary.id, authOnly: true },
    });

    await navigateTo({
      path: "/company-boundary/" + boundary.id,
    });
  } catch (error) {
    errorObject.value = error;
    showErrorNotification.value = true;
    setTimeout(() => (showErrorNotification.value = false), 6000);
  }
}

async function updateList(id) {
  const refreshesShownCompany = id === tierId.value;
  const nextCompany = await $fetch("/api/tiers/list", {
    method: "POST",
    body: { parentId: id },
  });

  const nextBoundary = await $fetch("/api/boundaries/list", {
    method: "POST",
    body: { TierId: id },
  });
  if (refreshesShownCompany && id !== tierId.value) return;
  tierList.value.length = 0;
  for (let i = 0; i < nextCompany.length; i++) {
    nextCompany[i].type = "Company";
    tierList.value.push(nextCompany[i]);
  }
  for (let i = 0; i < nextBoundary.length; i++) {
    nextBoundary[i].type = "Boundary";
    tierList.value.push(nextBoundary[i]);
  }
  if (id === tierId.value) loadRollup();
}

async function createCompany() {
  try {
    await $fetch("/api/tiers/create", {
      method: "POST",
      body: {
        name: companyName.value,
        parentId: tierId.value,
      },
    });
    updateList(tierId.value);
  } catch (err) {
    errorObject.value = err;
    showErrorNotification.value = true;
    setTimeout(() => (showErrorNotification.value = false), 6000);
  } finally {
    addCompany.value = false;
  }
}

const editCompanyInherit = ref(false);
const editCompanyInheritBefore = ref(false);
const editCompanyMayInherit = ref(false);

function editCompanyMenu(company) {
  editCompanyName.value = company.name;
  editId.value = company.id;
  editCompanyInherit.value = Boolean(company.inheritRoles);
  editCompanyInheritBefore.value = editCompanyInherit.value;
  editCompanyMayInherit.value = company.parentId !== null && mayChangeInheritance(company);
  addCompany.value = true;
}

async function updateEditDetails() {
  const editCompanyPkg = {
    id: editId.value,
    name: editCompanyName.value,
    ...(editCompanyMayInherit.value &&
      editCompanyInherit.value !== editCompanyInheritBefore.value && { inheritRoles: editCompanyInherit.value }),
  };
  addCompany.value = false;
  try {
    await $fetch("/api/tiers/edit", {
      method: "PUT",
      body: editCompanyPkg,
      watch: false,
    });
  } catch (error) {
    errorObject.value = error;
    showErrorNotification.value = true;
    setTimeout(() => (showErrorNotification.value = false), 6000);
  } finally {
    updateList(tierId.value);
  }
}

async function removeCompany(companyId) {
  try {
    loadingMsg.value = `Deleting ${companyTerm}`;
    loading.value = true;
    await $fetch("/api/tiers/remove", {
      method: "POST",
      body: { id: companyId },
    });
  } catch (error) {
    loading.value = false;
    errorObject.value = error;
    showErrorNotification.value = true;
    setTimeout(() => (showErrorNotification.value = false), 6000);
  } finally {
    await updateList(tierId.value);
    loading.value = false;
  }
}

function pagePosition(tierId) {
  const position = pages.value.findIndex((o) => o.tierId === tierId);
  return position;
}

function uniqueCompany(id, name, parentId) {
  if (pages.value.findIndex((o) => o.tierId === id) === -1) {
    if (pages.value.findIndex((o) => o.parentId === parentId) !== -1) {
      deleteBreadcrumb(parentId);
      addBreadcrumb({ name, tierId: id, parentId });
    } else {
      addBreadcrumb({ name, tierId: id, parentId });
    }
  }
}

function formatDate(isoDate) {
  try {
    const parsedDate = new Date(isoDate);

    const format = {
      timeZoneName: "short",
    };
    const formattedDate = parsedDate.toLocaleString("en-US", format);
    return formattedDate;
  } catch (error) {
    return "Invalid date";
  }
}
const typeCount = ref(0);

const nameA = ref();
const nameB = ref();
function sortTable(column) {
  tierList.value.sort((a, b) => {
    if (column === "Type") {
      nameA.value = a.type.toUpperCase(); // ignore upper and lowercase
      nameB.value = b.type.toUpperCase(); // ignore upper and lowercase
    } else if (column === "Name") {
      nameA.value = a.name.toUpperCase(); // ignore upper and lowercase
      nameB.value = b.name.toUpperCase(); // ignore upper and lowercase
    } else if (column === "Owner") {
      nameA.value = a.owner.email.toUpperCase(); // ignore upper and lowercase
      nameB.value = b.owner.email.toUpperCase(); // ignore upper and lowercase
    } else if (column === "Created") {
      return compareInstantsUnreadableLast(a.creationDate, b.creationDate, typeCount.value !== 0);
    } else if (column === "Update") {
      return compareInstantsUnreadableLast(a.lastUpdate, b.lastUpdate, typeCount.value !== 0);
    }
    if (nameA.value < nameB.value) {
      if (typeCount.value === 0) {
        return -1;
      } else {
        return 1;
      }
    }
    if (nameA.value > nameB.value) {
      if (typeCount.value === 0) {
        return 1;
      } else {
        return -1;
      }
    }
    // names must be equal
    return 0;
  });
  if (typeCount.value >= 1) {
    typeCount.value = 0;
  } else {
    typeCount.value++;
  }
}

const originalStigLibrary = ref("");
const loading = ref(false);
const openConfirmation = ref(false);

/// Stig Library baseline
const { data: stigLibrary } = await useFetch("/api/stigLibrary", { key: "stigLibrary" });
/// classification API
const { data: classLibrary } = await useFetch("/api/boundaries/listClassification");
// RMF Version API
const { data: rmfLibrary } = await useFetch("/api/boundaries/listRMFVersions");

function libraryLabel(lib) {
  if (!lib || !lib.libraryDate) return lib?.classification || "";
  const date = DateTime.fromISO(lib.libraryDate).toLocaleString(DateTime.DATE_MED);
  return [lib.classification, date, lib.revisionLabel].filter(Boolean).join(" - ");
}

const sortedStigLibrary = ref({});
if (!stigLibrary.value) {
  refreshNuxtData();
  location.reload();
} else {
  sortedStigLibrary.value = stigLibrary.value.sort((a, b) => {
    const nameA = a.libraryDate.toUpperCase(); // ignore upper and lowercase
    const nameB = b.libraryDate.toUpperCase(); // ignore upper and lowercase
    if (nameA > nameB) {
      return -1;
    }
    if (nameA < nameB) {
      return 1;
    }

    // names must be equal
    return 0;
  });
}

const boundaryData = ref();
const editData = ref();
const base = ref(sortedStigLibrary.value[0]);
const editBase = ref(sortedStigLibrary.value[0]);
const policyDoc = ref(rmfLibrary.value[0]);
const editPolicyDoc = ref(rmfLibrary.value[0]);
const classification = ref(classLibrary.value[0]);
const editClassification = ref(classLibrary.value[0]);
const cav = ref("");
const newCaveat = ref("");
const info = ref("");
const newName = ref("");

boundaryData.value = {
  name: info,
  StigLibraryId: base.value.id,
  TierId: tierId,
  ClassificationId: classification.value.id,
  caveats: cav.value,
  PolicyDocumentId: policyDoc.value.id,
};

function updateDetails() {
  boundaryData.value = {
    name: info,
    StigLibraryId: base.value.id,
    TierId: tierId,
    ClassificationId: classification.value.id,
    caveats: cav.value,
    PolicyDocumentId: policyDoc.value.id,
  };
}

const editInherit = ref(false);
const editInheritBefore = ref(false);
const editMayInherit = ref(false);

function editBoundaryMenu(enclave) {
  editId.value = enclave.id;
  editInherit.value = Boolean(enclave.inheritRoles);
  editInheritBefore.value = editInherit.value;
  editMayInherit.value = mayChangeInheritance(enclave);
  newName.value = enclave.name;
  editBase.value = sortedStigLibrary.value[sortedStigLibrary.value.findIndex((o) => o.id === enclave.StigLibraryId)];
  editClassification.value = classLibrary.value[classLibrary.value.findIndex((o) => o.id === enclave.ClassificationId)];
  newCaveat.value = enclave.caveats;
  editPolicyDoc.value = rmfLibrary.value.find((o) => o.id === enclave.PolicyDocumentId);
  originalStigLibrary.value = editBase.value;
  addBoundary.value = true;
}
function updateBoundaryEditDetails() {
  editData.value = {
    id: editId,
    name: newName,
    TierId: tierId,
    StigLibraryId: editBase.value.id,
    ClassificationId: editClassification.value.id,
    caveats: newCaveat,
    PolicyDocumentId: editPolicyDoc.value?.id,
    ...(editMayInherit.value && editInherit.value !== editInheritBefore.value && { inheritRoles: editInherit.value }),
  };
}
async function createBoundary(boundaryData) {
  try {
    await $fetch("/api/boundaries/create", {
      method: "POST",
      body: boundaryData,
    });
    location.reload();
  } catch (err) {
    errorObject.value = err;
    showErrorNotification.value = true;
    setTimeout(() => (showErrorNotification.value = false), 6000);
  }
}

async function confirmSelection() {
  if (originalStigLibrary.value.id === editData.value.StigLibraryId) {
    await editBoundary(editData.value);
  } else {
    openConfirmation.value = true;
  }
}

async function userConfirm() {
  loading.value = true;
  loadingMsg.value = "Changing STIG Library";
  try {
    const checkResult = await $fetch("/api/boundaries/checkStigLibrary", {
      method: "POST",
      body: { BoundaryId: editId.value, StigLibraryId: editData.value.StigLibraryId },
    });
    if (checkResult.results?.length) {
      warnings.value = checkResult.results;
      showWarnings.value = true;
      return;
    }
    await changeStigLibrary();
  } catch (err) {
    showRequestError(err);
  } finally {
    loading.value = false;
  }
}

async function warningConfirm() {
  showWarnings.value = false;
  loading.value = true;
  loadingMsg.value = "Changing STIG Library";
  try {
    await changeStigLibrary();
  } catch (err) {
    showRequestError(err);
  } finally {
    loading.value = false;
  }
}

async function changeStigLibrary() {
  const result = await $fetch("/api/boundaries/changeStigLibrary", {
    method: "POST",
    body: { BoundaryId: editId.value, StigLibraryId: editData.value.StigLibraryId },
  });
  const saved = await editBoundary(editData.value);
  const outcome = saved
    ? "STIG migration completed successfully."
    : "STIG migration completed, but saving the boundary failed. Save the boundary again to finish.";
  const message =
    `${outcome} Migrated: ${result.migrated} items with migrated data. ` +
    `Note: Of those migrated items, ${result.vulnOnly} items were matched only by vuln_num. ` +
    `${result.unmatched} items were unmatched and ${result.obsolete} items are obsolete. ` +
    `${result.skipped} items were skipped because the target already had data, which was kept.`;
  notificationStore.addNotification({
    type: saved ? "success" : "error",
    message,
    minTimeout: MIGRATION_SUMMARY_TIMEOUT_MS,
  });
}

function showRequestError(err) {
  addBoundary.value = false;
  errorObject.value = err;
  showErrorNotification.value = true;
  setTimeout(() => (showErrorNotification.value = false), 6000);
}

async function editBoundary(editData): Promise<boolean> {
  let success = true;
  try {
    await $fetch("/api/boundaries/edit", {
      method: "PUT",
      body: editData,
      watch: false,
    });
  } catch (err) {
    success = false;
    errorObject.value = err;
    showErrorNotification.value = true;
    setTimeout(() => (showErrorNotification.value = false), 6000);
  } finally {
    updateList(tierId.value);
    addBoundary.value = false;
  }
  return success;
}

async function removeBoundary(boundaryId) {
  try {
    loadingMsg.value = `Deleting ${boundaryTerm}`;
    loading.value = true;
    await $fetch("/api/boundaries/delete", {
      method: "POST",
      body: { id: boundaryId },
    });
  } catch (error) {
    loading.value = false;
    errorObject.value = error;
    showErrorNotification.value = true;
    setTimeout(() => (showErrorNotification.value = false), 6000);
  } finally {
    await updateList(tierId.value);
    loading.value = false;
  }
}
</script>
