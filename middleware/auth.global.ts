interface CurrentUser {
  UserRole?: {
    name?: string;
  };
}

export default defineNuxtRouteMiddleware(async (to) => {
  const publicPaths = ["/", "/login"];

  if (publicPaths.includes(to.path)) {
    return;
  }

  let user: CurrentUser | null | undefined;

  try {
    const fetchWithCookies = useRequestFetch();
    user = await fetchWithCookies<CurrentUser | null>("/api/auth/currentUser");
  } catch (error) {
    const fetchError = error as {
      status?: number;
      data?: { data?: { code?: string } };
    } | null | undefined;

    if (fetchError?.status === 401 && fetchError.data?.data?.code === "SESSION_EXPIRED") {
      return navigateTo("/?sessionExpired=true");
    }

    return navigateTo("/");
  }

  if (!user) {
    return navigateTo("/");
  }

  useState("currentUser").value = user;

  if (!to.path.startsWith("/administration")) {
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
