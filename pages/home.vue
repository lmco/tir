<template>
  <main class="">
    <div class="mx-auto max-w-7xl px-4 pb-12 sm:px-6 lg:px-8">
      <!-- Your content -->
      <DashBoardItems />
    </div>
  </main>
</template>

<script setup>
import { useNotificationStore } from "~/stores/NotificationStore";
import { heldLoginNotice } from "~/utils/identityConnect";

const route = useRoute();
const router = useRouter();

onMounted(() => {
  const notice = heldLoginNotice(route.query.connect);
  if (!notice) return;
  useNotificationStore().addNotification(notice);
  router.replace({ query: {} });
});
</script>
