function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, "");
}

const isDev = import.meta.env.MODE === "development";

const rawSiteUrl =
  import.meta.env.WXT_SITE_URL ||
  (isDev ? "http://localhost:3000" : "https://instarchiver.net");

const rawApiUrl =
  import.meta.env.WXT_API_URL ||
  (isDev ? "http://localhost:8000" : "https://api.instarchiver.net");

export const SITE_URL = stripTrailingSlashes(rawSiteUrl);
export const SITE_ORIGIN = new URL(SITE_URL).origin;
export const API_BASE_URL = stripTrailingSlashes(rawApiUrl);
