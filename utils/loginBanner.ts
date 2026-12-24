import { useNotificationStore } from "~/stores/NotificationStore";

export async function loadLoginBannerConfig(
  enable: Ref<boolean>,
  mode: Ref<"modal" | "checkbox">,
  html: Ref<string>,
  title: Ref<string>,
) {
  const notificationStore = useNotificationStore();

  try {
    const banner = await $fetch<{
      mode: string;
      title: string;
      html: string;
    }>("/api/config/loginBanner", { method: "GET" });

    if (banner) {
      enable.value = banner.mode !== "none";
      mode.value = banner.mode === "checkbox" ? "checkbox" : "modal";
      html.value = banner.html || "";
      title.value = banner.title || "";
    }
  } catch (error) {
    clientLogger.error({
      service: "banner",
      message: `Failed to load login banner config: ${error}`,
    });
    notificationStore.addNotification({
      type: "error",
      message: "Failed to load login banner settings",
    });
  }
}

export async function saveLoginBannerConfig(
  enabled: boolean,
  mode: "modal" | "checkbox",
  html: string,
  title: string,
) {
  const notificationStore = useNotificationStore();

  const storedMode = enabled ? mode : "none";

  try {
    await $fetch("/api/config/loginBanner", {
      method: "PUT",
      body: {
        mode: storedMode,
        html,
        title,
      },
    });

    notificationStore.addNotification({
      type: "success",
      message: "Login banner settings saved",
    });
  } catch (error) {
    clientLogger.error({
      service: "banner",
      message: `Failed to save login banner config: ${error}`,
    });
    notificationStore.addNotification({
      type: "error",
      message: "Failed to save login banner settings",
    });
  }
}
