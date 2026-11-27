import {
  AuthExpiredError,
  createApiClient,
  fetchMeWithAccessToken,
  getMe,
  refreshAccessToken,
} from "../api/client";
import { AUTH_PENDING_TTL_MS, EXTENSION_AUTH_PATH, validateAuthCallback } from "./handshake";
import {
  isAuthTokens,
  type AuthCallbackResponse,
  type AuthSession,
  type AuthTokens,
  type LogoutResponse,
  type PendingAuth,
  type StartLoginResponse,
  type SyncMeResponse,
} from "./types";

export interface StorageSlot<T> {
  getValue: () => Promise<T>;
  setValue: (value: T) => Promise<void>;
  removeValue: () => Promise<void>;
}

export interface CallbackSender {
  id?: string;
  tab?: { id?: number };
  frameId?: number;
  url?: string;
}

export interface SessionManagerDeps {
  sessionStorage: StorageSlot<AuthSession | null>;
  pendingStorage: StorageSlot<PendingAuth | null>;
  createTab: (url: string) => Promise<{ id?: number }>;
  runtimeId: string;
  siteUrl: string;
  siteOrigin: string;
  apiBaseUrl: string;
  fetchFn?: typeof fetch;
  now?: () => number;
}

/** Coordinates extension auth state, handoff validation, and single-flight JWT refresh. */
export function createSessionManager({
  sessionStorage,
  pendingStorage,
  createTab,
  runtimeId,
  siteUrl,
  siteOrigin,
  apiBaseUrl,
  fetchFn = fetch,
  now = Date.now,
}: SessionManagerDeps) {
  let sessionEpoch = 0;
  let refreshPromise: Promise<AuthTokens> | null = null;
  let startLoginPromise: Promise<StartLoginResponse> | null = null;
  let isCompletingLogin = false;

  const requestOpts = { baseUrl: apiBaseUrl, fetchFn };

  async function clearSession(): Promise<void> {
    sessionEpoch += 1;
    refreshPromise = null;
    await sessionStorage.removeValue();
  }

  function refreshSession(): Promise<AuthTokens> {
    if (refreshPromise) return refreshPromise;

    const startEpoch = sessionEpoch;
    const promise = (async () => {
      const current = await sessionStorage.getValue();
      if (!current?.tokens.refresh) {
        throw new AuthExpiredError("No refresh token stored");
      }

      try {
        const nextTokens = await refreshAccessToken(current.tokens.refresh, requestOpts);
        // Ignore stale refresh results if the user logged out or switched accounts mid-flight.
        if (sessionEpoch !== startEpoch) {
          throw new AuthExpiredError("Session changed during token refresh");
        }
        await sessionStorage.setValue({
          tokens: nextTokens,
          user: current.user,
        });
        return nextTokens;
      } catch (error) {
        if (error instanceof AuthExpiredError && sessionEpoch === startEpoch) {
          await clearSession();
        }
        throw error;
      } finally {
        if (sessionEpoch === startEpoch) {
          refreshPromise = null;
        }
      }
    })();

    refreshPromise = promise;
    return promise;
  }

  const apiClient = createApiClient({
    baseUrl: apiBaseUrl,
    fetchFn,
    getAccessToken: async () => (await sessionStorage.getValue())?.tokens.access,
    refreshSession,
    onAuthExpired: clearSession,
  });

  function startLogin(): Promise<StartLoginResponse> {
    if (startLoginPromise) return startLoginPromise;

    const promise = (async (): Promise<StartLoginResponse> => {
      try {
        const state = crypto.randomUUID();
        const url = `${siteUrl}${EXTENSION_AUTH_PATH}#state=${encodeURIComponent(state)}`;
        const tab = await createTab(url);
        if (typeof tab.id !== "number") {
          return { ok: false, error: "Could not open sign-in tab." };
        }
        await pendingStorage.setValue({
          state,
          tabId: tab.id,
          createdAt: now(),
        });
        return { ok: true };
      } catch {
        return { ok: false, error: "Could not open sign-in tab." };
      } finally {
        startLoginPromise = null;
      }
    })();

    startLoginPromise = promise;
    return promise;
  }

  async function verifyTokensWithBackend(tokens: AuthTokens) {
    const initial = await fetchMeWithAccessToken(tokens.access, requestOpts);
    if (initial.kind === "ok") {
      return { tokens, user: initial.user };
    }
    if (initial.failure === "terminal") {
      throw new AuthExpiredError("Account is inactive or unavailable");
    }

    const refreshed = await refreshAccessToken(tokens.refresh, requestOpts);
    const retried = await fetchMeWithAccessToken(refreshed.access, requestOpts);
    if (retried.kind === "ok") {
      return { tokens: refreshed, user: retried.user };
    }
    throw new AuthExpiredError("Session expired");
  }

  async function completeLogin(
    payload: { state: unknown; tokens: unknown },
    sender: CallbackSender
  ): Promise<AuthCallbackResponse> {
    if (isCompletingLogin) {
      return { ok: false, error: "Sign-in is already in progress." };
    }

    isCompletingLogin = true;
    try {
      const pending = await pendingStorage.getValue();
      const validation = validateAuthCallback({
        pending,
        state: payload.state,
        senderId: sender.id,
        runtimeId,
        senderTabId: sender.tab?.id,
        senderFrameId: sender.frameId,
        senderUrl: sender.url,
        expectedOrigin: siteOrigin,
        now: now(),
        ttlMs: AUTH_PENDING_TTL_MS,
      });

      if (!validation.valid) {
        if (validation.reason === "EXPIRED" && pending) {
          await pendingStorage.removeValue();
        }
        return {
          ok: false,
          error: "Sign-in request expired or is invalid. Please reopen sign-in from the extension.",
        };
      }

      if (!isAuthTokens(payload.tokens)) {
        await pendingStorage.removeValue();
        return { ok: false, error: "Invalid credentials received." };
      }

      try {
        const verified = await verifyTokensWithBackend(payload.tokens);
        sessionEpoch += 1;
        refreshPromise = null;
        await sessionStorage.setValue({
          tokens: verified.tokens,
          user: verified.user,
        });
        await pendingStorage.removeValue();
        return { ok: true };
      } catch (error) {
        if (error instanceof AuthExpiredError) {
          return {
            ok: false,
            code: "SESSION_EXPIRED",
            error: "Your session expired. Please sign in with Google.",
          };
        }
        return {
          ok: false,
          error: "Could not reach Instarchiver. Please try again.",
        };
      }
    } finally {
      isCompletingLogin = false;
    }
  }

  async function syncMe(): Promise<SyncMeResponse> {
    const startEpoch = sessionEpoch;
    const current = await sessionStorage.getValue();
    if (!current) {
      return { ok: true, user: null, expired: false };
    }

    try {
      const user = await getMe(apiClient);
      if (sessionEpoch === startEpoch) {
        const latest = await sessionStorage.getValue();
        if (latest) {
          await sessionStorage.setValue({
            tokens: latest.tokens,
            user,
          });
        }
      }
      return { ok: true, user, expired: false };
    } catch (error) {
      if (error instanceof AuthExpiredError) {
        return {
          ok: false,
          user: null,
          expired: true,
          error: "Your session expired. Please sign in again.",
        };
      }
      return {
        ok: false,
        user: current.user,
        expired: false,
        error: "Could not reach Instarchiver. Showing saved account.",
      };
    }
  }

  async function logout(): Promise<LogoutResponse> {
    await clearSession();
    await pendingStorage.removeValue();
    return { ok: true };
  }

  async function handleTabRemoved(tabId: number): Promise<void> {
    const pending = await pendingStorage.getValue();
    if (pending?.tabId === tabId) {
      await pendingStorage.removeValue();
    }
  }

  return {
    startLogin,
    completeLogin,
    syncMe,
    logout,
    refreshSession,
    handleTabRemoved,
  };
}
