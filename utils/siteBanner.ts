import { useNotificationStore } from "~/stores/NotificationStore";
import { useBannerStore } from "~/stores/BannerStore";

export async function loadSiteBannerConfig(
  visible: Ref<boolean>,
  html: Ref<string>,
  color: Ref<string>,
) {
  const notificationStore = useNotificationStore();

  try {
    const banner = await $fetch<{
      visible: boolean;
      html: string;
      color: string;
    }>("/api/config/siteBanner");

    if (banner) {
      visible.value = banner.visible;
      html.value = banner.html;
      color.value = banner.color;
    }
  } catch (error) {
    clientLogger.error({
      service: "banner",
      message: `Failed to load site banner config: ${error}`,
    });
    notificationStore.addNotification({
      type: "error",
      message: "Failed to load site banner settings",
    });
  }
}

export async function saveSiteBannerConfig(visible: boolean, html: string, color: string) {
  const notificationStore = useNotificationStore();
  const bannerStore = useBannerStore();

  try {
    await $fetch("/api/config/siteBanner", {
      method: "PUT",
      body: {
        visible,
        html,
        color,
      },
    });

    bannerStore.visible = visible;
    bannerStore.html = html;
    bannerStore.color = color;

    notificationStore.addNotification({
      type: "success",
      message: "Site banner settings saved",
    });
  } catch (error) {
    clientLogger.error({
      service: "banner",
      message: `Failed to save site banner config: ${error}`,
    });
    notificationStore.addNotification({
      type: "error",
      message: "Failed to save site banner settings",
    });
  }
}
