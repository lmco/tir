import { latestRequest } from "~/utils/latestRequest";

/** The navigation started last wins, and a refresh never replaces a list shown by a navigation since it started. */
export function companyListLoads() {
  const latestNavigation = latestRequest();
  const latestRefresh = latestRequest();
  let navigationsShown = 0;

  async function navigate<T>(load: () => Promise<T>, show: (list: T) => void) {
    const result = await latestNavigation(load);
    if (result.kind === "superseded") return false;
    navigationsShown++;
    show(result.value);
    return true;
  }

  async function refresh<T>(load: () => Promise<T>, show: (list: T) => void) {
    const shownAtStart = navigationsShown;
    try {
      const result = await latestRefresh(load);
      if (result.kind === "superseded" || shownAtStart !== navigationsShown) return false;
      show(result.value);
      return true;
    } catch (error) {
      if (shownAtStart !== navigationsShown) return false;
      throw error;
    }
  }

  return { navigate, refresh };
}
