import { defineStore } from "pinia";

export type NotificationType = "success" | "error";

export interface Notification {
  id: number;
  type: NotificationType;
  message: string;
  title?: string;
  minTimeout?: number;
  persistent?: boolean;
}

const DEFAULT_TIMEOUT = 3000;
let lastNotificationId = 0;

export const useNotificationStore = defineStore("NotificationStore", {
  state: () => ({
    timeout: DEFAULT_TIMEOUT,
    queue: [] as Notification[],
    timeoutHandle: null as ReturnType<typeof setTimeout> | null,
  }),
  actions: {
    async loadTimeout() {
      const { data } = await useFetch<{ timeout: number }>("/api/config/notification");

      if (data.value && typeof data.value.timeout === "number") {
        this.timeout = data.value.timeout;
      }
    },
    async setTimeout(newTimeout: number) {
      await $fetch("/api/config/notification", {
        method: "PUT",
        body: { timeout: newTimeout },
      });
      this.timeout = newTimeout;
    },
    addNotification(notification: Omit<Notification, "id">) {
      const note: Notification = {
        id: ++lastNotificationId,
        ...notification,
      };
      this.queue.push(note);

      if (!this.timeoutHandle) {
        this._scheduleNextRemoval();
      }
    },
    removeNotification() {
      this.queue.shift();
      this._scheduleNextRemoval();
    },
    removeNotificationById(id: number) {
      const idx = this.queue.findIndex((n) => n.id === id);
      if (idx !== -1) {
        this.queue.splice(idx, 1);
        this._scheduleNextRemoval();
      }
    },
    _scheduleNextRemoval() {
      this._clearScheduledTimeout();
      const oldestAutoDismissed = this.queue.find((n) => n.persistent !== true);
      if (!oldestAutoDismissed) return;
      const delay = Math.max(this.timeout, oldestAutoDismissed.minTimeout ?? 0);
      this.timeoutHandle = setTimeout(() => {
        this.timeoutHandle = null;
        this.removeNotificationById(oldestAutoDismissed.id);
      }, delay);
    },
    _clearScheduledTimeout() {
      if (this.timeoutHandle) {
        clearTimeout(this.timeoutHandle);
        this.timeoutHandle = null;
      }
    },
  },
});
