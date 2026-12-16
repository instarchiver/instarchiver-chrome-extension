import {
  AuthExpiredError,
  createApiClient,
  fetchMeWithAccessToken,
  getMe,
  refreshAccessToken,
} from "../api/client";
import { normalizeInstagramPostUrl } from "../instagram/url";
import { archivePostRequest, archiveStoryRequest, mapArchiveError } from "../posts/archive";
import type { ArchivePostResponse } from "../posts/types";
import { AUTH_PENDING_TTL_MS, EXTENSION_AUTH_PATH, validateAuthCallback } from "./handshake";
import {
  isAuthTokens,
  type AuthCallbackResponse,
  type AuthSession,
  type AuthStatus,
  type AuthTokens,
  type LogoutResponse,
  type PendingAuth,
  type StartLoginResponse,
  type SyncMeResponse,
} from "./types";

const DEFAULT_KEEP_ALIVE_INTERVAL_MS = 20_000;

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
  statusStorage?: StorageSlot<AuthStatus>;
  pendingStorage: StorageSlot<PendingAuth | null>;
  createTab: (url: string) => Promise<{ id?: number }>;
  runtimeId: string;
  siteUrl: string;
  siteOrigin: string;
  apiBaseUrl: string;
  fetchFn?: typeof fetch;
  now?: () => number;
  keepAlive?: () => Promise<unknown>;
  keepAliveIntervalMs?: number;
}

/** Coordinates extension auth state, handoff validation, archiving, and JWT refresh. */
export function createSessionManager({
  sessionStorage,
  statusStorage,
  pendingStorage,
  createTab,
  runtimeId,
  siteUrl,
  siteOrigin,
  apiBaseUrl,
  fetchFn = fetch,
  now = Date.now,
  keepAlive,
  keepAliveIntervalMs = DEFAULT_KEEP_ALIVE_INTERVAL_MS,
}: SessionManagerDeps) {
  let sessionEpoch = 0;
  let refreshPromise: Promise<AuthTokens> | null = null;
  let startLoginPromise: Promise<StartLoginResponse> | null = null;
  let isCompletingLogin = false;
  const inFlightArchives = new Map<string, Promise<ArchivePostResponse>>();
  const activeArchiveControllers = new Set<AbortController>();
  let keepAliveTimer: ReturnType<typeof setInterval> | null = null;

  const requestOpts = { baseUrl: apiBaseUrl, fetchFn };

  function ensureKeepAlive() {
    if (!keepAlive || keepAliveTimer !== null) return;
    keepAliveTimer = setInterval(() => {
      void keepAlive().catch(() => {});
    }, keepAliveIntervalMs);
  }

  function stopKeepAliveIfIdle() {
    if (activeArchiveControllers.size === 0 && keepAliveTimer !== null) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
  }

  function abortAllInFlightArchives() {
    for (const controller of activeArchiveControllers) {
      controller.abort();
    }
    activeArchiveControllers.clear();
    inFlightArchives.clear();
    stopKeepAliveIfIdle();
  }

  async function syncStatusFromSession(session: AuthSession | null): Promise<void> {
    if (!statusStorage) return;
    await statusStorage.setValue(
      session
        ? { authenticated: true, userId: session.user.id }
        : { authenticated: false, userId: null }
    );
  }

  async function syncAuthStatus(): Promise<void> {
    const current = await sessionStorage.getValue();
    await syncStatusFromSession(current);
  }

  async function getAuthStatus(): Promise<AuthStatus> {
    const current = await sessionStorage.getValue();
    const status: AuthStatus = current?.user
      ? { authenticated: true, userId: current.user.id }
      : { authenticated: false, userId: null };
    if (statusStorage) {
      await statusStorage.setValue(status);
    }
    return status;
  }

  async function clearSession(expectedEpoch?: number): Promise<void> {
    if (expectedEpoch !== undefined && expectedEpoch !== sessionEpoch) {
      return;
    }
    sessionEpoch += 1;
    refreshPromise = null;
    abortAllInFlightArchives();
    await sessionStorage.removeValue();
    await syncStatusFromSession(null);
  }

  function refreshSession(expectedEpoch?: number): Promise<AuthTokens> {
    if (expectedEpoch !== undefined && expectedEpoch !== sessionEpoch) {
      return Promise.reject(new AuthExpiredError("Session changed during request"));
    }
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
          await clearSession(startEpoch);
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
    getEpoch: () => sessionEpoch,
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
        abortAllInFlightArchives();
        const nextSession = {
          tokens: verified.tokens,
          user: verified.user,
        };
        await sessionStorage.setValue(nextSession);
        await syncStatusFromSession(nextSession);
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
      await syncStatusFromSession(null);
      return { ok: true, user: null, expired: false };
    }

    try {
      const user = await getMe(apiClient);
      if (sessionEpoch === startEpoch) {
        const latest = await sessionStorage.getValue();
        if (latest) {
          const updatedSession = {
            tokens: latest.tokens,
            user,
          };
          await sessionStorage.setValue(updatedSession);
          await syncStatusFromSession(updatedSession);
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

  function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  async function archivePost(rawUrl: unknown, rawPayload?: unknown): Promise<ArchivePostResponse> {
    const canonicalUrl = normalizeInstagramPostUrl(rawUrl);
    if (!canonicalUrl) {
      return {
        ok: false,
        code: "INVALID_URL",
        error: "Enter a valid Instagram post or reel URL.",
      };
    }

    let validatedRaw: Record<string, unknown> | undefined;
    if (rawPayload !== undefined) {
      if (!isPlainObject(rawPayload)) {
        return { ok: false, error: "Invalid raw post payload." };
      }
      validatedRaw = rawPayload;
    }

    const mode = validatedRaw !== undefined ? "raw" : "url";
    return runArchive(
      `${mode}:${canonicalUrl}`,
      (signal) => archivePostRequest(apiClient, canonicalUrl, signal, validatedRaw),
      validatedRaw !== undefined
    );
  }

  async function archiveStory(rawPayload: unknown): Promise<ArchivePostResponse> {
    if (!isPlainObject(rawPayload)) {
      return { ok: false, error: "Invalid raw story payload." };
    }
    const rawPk =
      typeof rawPayload.pk === "string" || typeof rawPayload.pk === "number"
        ? String(rawPayload.pk)
        : "";
    const dedupePk = rawPk.split("_", 1)[0] || rawPk;
    return runArchive(
      `story:${dedupePk}`,
      (signal) => archiveStoryRequest(apiClient, rawPayload, signal),
      true
    );
  }

  /** Shares one in-flight request per key and drops results that land after a logout or re-login. */
  async function runArchive(
    dedupeKey: string,
    send: (signal: AbortSignal) => Promise<void>,
    hasRaw: boolean
  ): Promise<ArchivePostResponse> {
    const current = await sessionStorage.getValue();
    if (!current?.tokens.access) {
      await syncStatusFromSession(null);
      return {
        ok: false,
        code: "SESSION_EXPIRED",
        error: "Please sign in with Instarchiver first.",
      };
    }

    const startEpoch = sessionEpoch;
    const key = `${startEpoch}:${dedupeKey}`;
    const existing = inFlightArchives.get(key);
    if (existing) return existing;

    const controller = new AbortController();
    activeArchiveControllers.add(controller);
    ensureKeepAlive();

    let promise!: Promise<ArchivePostResponse>;
    promise = (async (): Promise<ArchivePostResponse> => {
      try {
        await send(controller.signal);
        if (controller.signal.aborted || sessionEpoch !== startEpoch) {
          return {
            ok: false,
            code: "SESSION_EXPIRED",
            error: "Session changed. Please sign in again.",
          };
        }
        return { ok: true };
      } catch (error) {
        if (controller.signal.aborted || sessionEpoch !== startEpoch) {
          return {
            ok: false,
            code: "SESSION_EXPIRED",
            error: "Session changed. Please sign in again.",
          };
        }
        return mapArchiveError(error, hasRaw);
      } finally {
        activeArchiveControllers.delete(controller);
        stopKeepAliveIfIdle();
        if (inFlightArchives.get(key) === promise) {
          inFlightArchives.delete(key);
        }
      }
    })();

    inFlightArchives.set(key, promise);
    return promise;
  }

  return {
    startLogin,
    completeLogin,
    syncMe,
    syncAuthStatus,
    getAuthStatus,
    archivePost,
    archiveStory,
    logout,
    refreshSession,
    handleTabRemoved,
  };
}
