import { useNotificationStore } from "~/stores/NotificationStore";
import type { ApiErrorData } from "~/types/apiError";
const NOT_AUTHENTICATED = 401;

export const useAlertsStore = defineStore("alerts", {
  state: () => ({
    alerts: [],
    pollingInterval: null,
    userId: null,
  }),

  actions: {
    refresh() {
      if (this.userId) this.fetchAlerts(this.userId);
    },
    
    reportError(title: string, error: unknown) {
      const requestError = error as {
        data?: { statusMessage?: string; data?: ApiErrorData };
        message?: string;
      };
      const apiError = requestError?.data?.data;
      const message =
        apiError?.issues?.[0]?.message ||
        apiError?.message ||
        requestError?.data?.statusMessage ||
        requestError?.message ||
        "The request failed.";

      useNotificationStore().addNotification({ type: "error", title, message });
    },

    async fetchAlerts(userId) {
      if (!userId) return;

      try {
        this.alerts = await $fetch(`/api/config/alert`, {
          method: "GET",
          query: { userId },
          credentials: "include",
        });
      } catch (error) {
        const err = error as { statusCode?: number; response?: { status?: number } };
        const status = err?.statusCode ?? err?.response?.status;
        if (status === NOT_AUTHENTICATED) {
          this.stopPolling();
          navigateTo("/");
          return;
        }
        clientLogger.error({
          service: "alerts",
          message: `Error fetching alerts: status ${status ?? "unknown"}`,
        });
      }
    },

    startPolling(userId) {
      if (!userId) return;
      if (this.pollingInterval) return;

      this.userId = userId;
      this.fetchAlerts(userId); // Initial fetch

      this.pollingInterval = setInterval(() => {
        this.fetchAlerts(userId);
      }, 60000); // Poll every 60 seconds
    },

    stopPolling() {
      if (this.pollingInterval) {
        clearInterval(this.pollingInterval);
        this.pollingInterval = null;
      }
    },
  },
});
