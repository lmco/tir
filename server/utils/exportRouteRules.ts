// Route rules for the endpoints that send a file download (workbooks, checklist
// archives, CSV and JSON exports). `no-store` keeps the browser from holding a
// copy that a later user of the same machine could open after sign-out.
//
// nuxt.config.ts spreads these into `routeRules`. A new download endpoint under
// /api/export or /api/boundaries/:boundaryId/exports is covered by the wildcard
// rules. One anywhere else needs its own entry here, and
// tests/server/utils/exportRouteRules.test.ts fails until it has one.
const noStore = { headers: { "Cache-Control": "no-store" } };

export const exportRouteRules = {
  "/api/export/**": noStore,
  "/api/boundaries/:boundaryId/exports/**": noStore,
  "/api/boundaries/ckl2": noStore,
  "/api/boundaries/export": noStore,
  "/api/boundaries/findingsDownload": noStore,
  "/api/boundaries/nessus": noStore,
  "/api/boundaries/poamDownload": noStore,
  "/api/boundaries/ppsm": noStore,
  "/api/boundaries/sctmDownload": noStore,
  "/api/boundaries/ssaDownload": noStore,
};
