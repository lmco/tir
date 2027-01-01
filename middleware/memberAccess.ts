export default defineNuxtRouteMiddleware(async (to) => {
  try {
    // useFetch would reuse the first answer on a repeat visit, so a removed member would get in.
    const fetchWithCookies = useRequestFetch();
    await fetchWithCookies("/api/boundaries/summary", {
      query: { BoundaryId: to.params.boundaryId, authOnly: true },
    });
  } catch {
    return navigateTo("/home");
  }
});
