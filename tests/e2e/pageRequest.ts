import type { Page } from "@playwright/test";

export type PageRequestInit = {
  method?: string;
  json?: unknown;
  headers?: Record<string, string>;
  base64Body?: string;
};

export type PageResponse = { status: number; location: string | null; body: any };

// The session cookie is Secure, which a Playwright request context drops over plain http,
// so requests go through the page's own fetch.
export function pageRequest(page: Page) {
  return (url: string, init: PageRequestInit = {}): Promise<PageResponse> =>
    page.evaluate(
      async ({ url, init }) => {
        const headers: Record<string, string> = { ...init.headers };
        let body: BodyInit | undefined;
        if (init.json !== undefined) {
          headers["content-type"] = "application/json";
          body = JSON.stringify(init.json);
        }
        if (init.base64Body) {
          body = Uint8Array.from(atob(init.base64Body), (char) => char.charCodeAt(0));
        }
        const response = await fetch(url, { method: init.method ?? "GET", headers, body });
        const text = await response.text();
        let parsed: unknown = text;
        try {
          parsed = JSON.parse(text);
        } catch {}
        return {
          status: response.status,
          location: response.headers.get("location"),
          body: parsed,
        };
      },
      { url, init },
    );
}
