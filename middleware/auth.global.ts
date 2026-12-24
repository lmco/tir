export default defineNuxtRouteMiddleware(async (to) => {
  const publicPaths = ["/", "/login"];
  if (publicPaths.includes(to.path)) return;

  let user: any;
  try {
    const fetchWithCookies = useRequestFetch();
    user = await fetchWithCookies("/api/auth/currentUser");
  } catch (error: any) {
    const status = error?.statusCode ?? error?.status ?? error?.response?.status;
    if (status === 401) return navigateTo("/");
  }

  useState("currentUser").value = user ?? null;

  if (user && to.fullPath.startsWith("/administration")) {
    if (!user.UserRole?.name?.toUpperCase().includes("ADMIN")) {
      return abortNavigation("Insufficient permissions.");
    }
  }
});
