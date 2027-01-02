interface CurrentUser {
  UserRole?: {
    name?: string;
  };
}

export default defineNuxtRouteMiddleware(async (to) => {
  const publicPaths = ["/", "/login"];
  const currentUserError = useState<unknown>("currentUserError", () => null);
  currentUserError.value = null;

  if (publicPaths.includes(to.path)) {
    return;
  }

  let user: CurrentUser | null | undefined;

  try {
    const fetchWithCookies = useRequestFetch();
    user = await fetchWithCookies<CurrentUser | null>("/api/auth/currentUser");
  } catch (error) {
    const fetchError = error as
      | {
          status?: number;
          message?: string;
          data?: { data?: { code?: string } };
        }
      | null
      | undefined;

    if (fetchError?.status === 401) {
      return navigateTo(
        fetchError.data?.data?.code === "SESSION_EXPIRED" ? "/?sessionExpired=true" : "/",
      );
    }

    currentUserError.value = { message: fetchError?.message, data: fetchError?.data };
  }

  if (!user && !currentUserError.value) {
    return navigateTo("/");
  }

  useState("currentUser").value = user ?? null;

  if (!user || !to.path.startsWith("/administration")) {
    return;
  }

  if (!user.UserRole?.name?.toUpperCase().includes("ADMIN")) {
    return abortNavigation(
      createError({
        statusCode: 403,
        statusMessage: "Insufficient permissions.",
      }),
    );
  }
});
