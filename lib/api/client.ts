import { API_BASE_URL } from "../config";
import {
  isAuthTokens,
  isAuthUser,
  normalizeAuthUser,
  type AuthTokens,
  type AuthUser,
} from "../auth/types";

export const FETCH_TIMEOUT_MS = 15_000;

const TERMINAL_AUTH_CODES = new Set(["user_inactive", "user_not_found"]);
const REFRESHABLE_AUTH_CODES = new Set([
  "token_not_valid",
  "authentication_failed",
  "not_authenticated",
]);

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly url: string,
    public readonly body?: unknown
  ) {
    super(`Request failed (${status}): ${url}`);
    this.name = "ApiError";
  }
}

export class AuthExpiredError extends Error {
  constructor(message = "Session expired") {
    super(message);
    this.name = "AuthExpiredError";
  }
}

export function buildApiUrl(path: string, baseUrl = API_BASE_URL): string {
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return new URL(path, normalizedBase).toString();
}

async function parseJsonSafe(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

function getErrorCode(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || !("code" in body)) {
    return undefined;
  }
  return typeof body.code === "string" ? body.code : undefined;
}

export type AuthFailureKind = "none" | "refreshable" | "terminal";

export async function classifyAuthFailure(res: Response): Promise<AuthFailureKind> {
  if (res.status !== 401 && res.status !== 403) return "none";

  const body = await parseJsonSafe(res.clone());
  const code = getErrorCode(body);
  if (code && TERMINAL_AUTH_CODES.has(code)) return "terminal";
  if (res.status === 401) return "refreshable";
  if (code && REFRESHABLE_AUTH_CODES.has(code)) return "refreshable";
  return "none";
}

function buildRequestInit(init: RequestInit, access?: string): RequestInit {
  const headers = new Headers(init.headers);
  if (access) headers.set("Authorization", `Bearer ${access}`);
  else headers.delete("Authorization");

  return {
    ...init,
    headers,
    // Omit cookies so Django SessionAuthentication cannot override Bearer JWTs.
    credentials: "omit",
    signal: init.signal ?? AbortSignal.timeout(FETCH_TIMEOUT_MS),
  };
}

export interface RequestOptions {
  baseUrl?: string;
  fetchFn?: typeof fetch;
}

export async function refreshAccessToken(
  refreshToken: string,
  { baseUrl = API_BASE_URL, fetchFn = fetch }: RequestOptions = {}
): Promise<AuthTokens> {
  const url = buildApiUrl("/authentication/refresh/", baseUrl);
  const res = await fetchFn(
    url,
    buildRequestInit({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh: refreshToken }),
    })
  );

  if (res.status === 400 || res.status === 401) {
    throw new AuthExpiredError("Refresh token is invalid or expired");
  }

  const body = await parseJsonSafe(res);
  if (!res.ok) {
    throw new ApiError(res.status, url, body);
  }
  if (!isAuthTokens(body)) {
    throw new ApiError(res.status, url, body);
  }

  return { access: body.access, refresh: body.refresh };
}

export type FetchMeDirectResult =
  | { kind: "ok"; user: AuthUser }
  | { kind: "auth_error"; failure: Exclude<AuthFailureKind, "none"> };

export async function fetchMeWithAccessToken(
  accessToken: string,
  { baseUrl = API_BASE_URL, fetchFn = fetch }: RequestOptions = {}
): Promise<FetchMeDirectResult> {
  const url = buildApiUrl("/authentication/me/", baseUrl);
  const res = await fetchFn(url, buildRequestInit({ method: "GET" }, accessToken));

  const failure = await classifyAuthFailure(res);
  if (failure !== "none") {
    return { kind: "auth_error", failure };
  }

  const body = await parseJsonSafe(res);
  if (!res.ok || !isAuthUser(body)) {
    throw new ApiError(res.status, url, body);
  }

  return { kind: "ok", user: normalizeAuthUser(body) };
}

export interface ApiClientDeps extends RequestOptions {
  getAccessToken: () => Promise<string | undefined>;
  refreshSession: () => Promise<AuthTokens>;
  onAuthExpired: () => Promise<void>;
}

export function createApiClient({
  getAccessToken,
  refreshSession,
  onAuthExpired,
  baseUrl = API_BASE_URL,
  fetchFn = fetch,
}: ApiClientDeps) {
  async function fetchJson<T>(
    path: string,
    init: RequestInit & { auth?: boolean } = {}
  ): Promise<T> {
    const { auth = true, ...requestInit } = init;
    const url = buildApiUrl(path, baseUrl);
    const access = auth ? await getAccessToken() : undefined;

    if (auth && !access) {
      throw new AuthExpiredError("No access token available");
    }

    let res = await fetchFn(url, buildRequestInit(requestInit, access));

    if (auth) {
      const failure = await classifyAuthFailure(res);
      if (failure === "terminal") {
        await onAuthExpired();
        throw new AuthExpiredError("Account is inactive or unavailable");
      }

      if (failure === "refreshable") {
        const nextTokens = await refreshSession();
        res = await fetchFn(url, buildRequestInit(requestInit, nextTokens.access));

        const retryFailure = await classifyAuthFailure(res);
        if (retryFailure !== "none") {
          await onAuthExpired();
          throw new AuthExpiredError("Session expired");
        }
      }
    }

    const body = await parseJsonSafe(res);
    if (!res.ok) {
      throw new ApiError(res.status, url, body);
    }
    if (body === undefined) {
      throw new ApiError(res.status, url, undefined);
    }

    return body as T;
  }

  return { fetchJson };
}

export async function getMe(
  apiClient: ReturnType<typeof createApiClient>
): Promise<AuthUser> {
  const data = await apiClient.fetchJson<unknown>("/authentication/me/");
  if (!isAuthUser(data)) {
    throw new ApiError(200, "/authentication/me/", data);
  }
  return normalizeAuthUser(data);
}
