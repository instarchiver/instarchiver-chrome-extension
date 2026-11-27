import { describe, expect, it, vi } from "vitest";
import { AuthExpiredError } from "@/lib/api/client";
import { createSessionManager, type StorageSlot } from "@/lib/auth/session";
import type { AuthSession, AuthUser, PendingAuth } from "@/lib/auth/types";

function createMemorySlot<T>(initial: T): StorageSlot<T> {
  let value = initial;
  return {
    getValue: async () => value,
    setValue: async (next) => {
      value = next;
    },
    removeValue: async () => {
      value = null as T;
    },
  };
}

const SAMPLE_USER: AuthUser = {
  id: 7,
  username: "arter",
  email: "arter@example.com",
  name: "Arter",
  photo_url: "https://example.com/avatar.png",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function setup({
  initialSession = null,
  initialPending = null,
  fetchFn = vi.fn() as unknown as typeof fetch,
  createTab = vi.fn(async () => ({ id: 101 })),
}: {
  initialSession?: AuthSession | null;
  initialPending?: PendingAuth | null;
  fetchFn?: typeof fetch;
  createTab?: (url: string) => Promise<{ id?: number }>;
} = {}) {
  const sessionStorage = createMemorySlot<AuthSession | null>(initialSession);
  const pendingStorage = createMemorySlot<PendingAuth | null>(initialPending);
  let nowMs = 1_000_000;

  const manager = createSessionManager({
    sessionStorage,
    pendingStorage,
    createTab,
    runtimeId: "ext-id",
    siteUrl: "https://instarchiver.net",
    siteOrigin: "https://instarchiver.net",
    apiBaseUrl: "https://api.instarchiver.net",
    fetchFn,
    now: () => nowMs,
  });

  return {
    manager,
    sessionStorage,
    pendingStorage,
    createTab,
    advanceTime: (ms: number) => {
      nowMs += ms;
    },
  };
}

describe("createSessionManager", () => {
  it("deduplicates concurrent startLogin calls and uses hash state", async () => {
    let resolveTab!: (tab: { id: number }) => void;
    const createTab = vi.fn<(url: string) => Promise<{ id?: number }>>(
      () =>
        new Promise<{ id: number }>((resolve) => {
          resolveTab = resolve;
        })
    );
    const { manager, pendingStorage } = setup({ createTab });

    const p1 = manager.startLogin();
    const p2 = manager.startLogin();
    resolveTab({ id: 55 });

    await expect(Promise.all([p1, p2])).resolves.toEqual([
      { ok: true },
      { ok: true },
    ]);
    expect(createTab).toHaveBeenCalledTimes(1);
    const openedUrl = createTab.mock.calls[0][0];
    expect(openedUrl).toMatch(/^https:\/\/instarchiver\.net\/extensions\/chrome\/auth#state=/);
    const pending = await pendingStorage.getValue();
    expect(pending?.tabId).toBe(55);
  });

  it("completes login and refreshes expired handed-off access token automatically", async () => {
    const fetchFn = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const target = String(url);
      const authHeader = new Headers(init?.headers).get("Authorization");
      if (target.endsWith("/authentication/me/") && authHeader === "Bearer old-access") {
        return jsonResponse({ code: "token_not_valid" }, 403);
      }
      if (target.endsWith("/authentication/refresh/")) {
        return jsonResponse({ access: "new-access", refresh: "new-refresh" });
      }
      if (target.endsWith("/authentication/me/") && authHeader === "Bearer new-access") {
        return jsonResponse(SAMPLE_USER);
      }
      throw new Error(`Unexpected fetch: ${target}`);
    }) as unknown as typeof fetch;

    const { manager, sessionStorage, pendingStorage } = setup({
      initialPending: { state: "s1", tabId: 42, createdAt: 1_000_000 },
      fetchFn,
    });

    const result = await manager.completeLogin(
      { state: "s1", tokens: { access: "old-access", refresh: "old-refresh" } },
      {
        id: "ext-id",
        tab: { id: 42 },
        frameId: 0,
        url: "https://instarchiver.net/extensions/chrome/auth",
      }
    );

    expect(result).toEqual({ ok: true });
    expect(await sessionStorage.getValue()).toEqual({
      tokens: { access: "new-access", refresh: "new-refresh" },
      user: SAMPLE_USER,
    });
    expect(await pendingStorage.getValue()).toBeNull();
  });

  it("keeps pending state when backend is unreachable during completeLogin", async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch;

    const { manager, pendingStorage } = setup({
      initialPending: { state: "s1", tabId: 42, createdAt: 1_000_000 },
      fetchFn,
    });

    const result = await manager.completeLogin(
      { state: "s1", tokens: { access: "a1", refresh: "r1" } },
      {
        id: "ext-id",
        tab: { id: 42 },
        frameId: 0,
        url: "https://instarchiver.net/extensions/chrome/auth",
      }
    );

    expect(result).toEqual({
      ok: false,
      error: "Could not reach Instarchiver. Please try again.",
    });
    expect(await pendingStorage.getValue()).not.toBeNull();
  });

  it("deduplicates concurrent refreshSession calls", async () => {
    let resolveRefresh!: (res: Response) => void;
    let markStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const fetchFn = vi.fn(() => {
      markStarted();
      return new Promise<Response>((resolve) => {
        resolveRefresh = resolve;
      });
    }) as unknown as typeof fetch;

    const { manager, sessionStorage } = setup({
      initialSession: {
        tokens: { access: "old-a", refresh: "old-r" },
        user: SAMPLE_USER,
      },
      fetchFn,
    });

    const r1 = manager.refreshSession();
    const r2 = manager.refreshSession();
    await fetchStarted;
    resolveRefresh(jsonResponse({ access: "fresh-a", refresh: "fresh-r" }));

    await expect(Promise.all([r1, r2])).resolves.toEqual([
      { access: "fresh-a", refresh: "fresh-r" },
      { access: "fresh-a", refresh: "fresh-r" },
    ]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect((await sessionStorage.getValue())?.tokens).toEqual({
      access: "fresh-a",
      refresh: "fresh-r",
    });
  });

  it("prevents in-flight refresh from restoring session after logout", async () => {
    let resolveRefresh!: (res: Response) => void;
    let markStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const fetchFn = vi.fn(() => {
      markStarted();
      return new Promise<Response>((resolve) => {
        resolveRefresh = resolve;
      });
    }) as unknown as typeof fetch;

    const { manager, sessionStorage } = setup({
      initialSession: {
        tokens: { access: "old-a", refresh: "old-r" },
        user: SAMPLE_USER,
      },
      fetchFn,
    });

    const refreshPromise = manager.refreshSession();
    await fetchStarted;
    await manager.logout();
    resolveRefresh(jsonResponse({ access: "fresh-a", refresh: "fresh-r" }));

    await expect(refreshPromise).rejects.toBeInstanceOf(AuthExpiredError);
    expect(await sessionStorage.getValue()).toBeNull();
  });

  it("preserves cached user on transient syncMe error and clears on expired refresh", async () => {
    const offlineFetch = vi.fn(async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch;

    const offlineSetup = setup({
      initialSession: {
        tokens: { access: "a1", refresh: "r1" },
        user: SAMPLE_USER,
      },
      fetchFn: offlineFetch,
    });

    const offlineResult = await offlineSetup.manager.syncMe();
    expect(offlineResult.ok).toBe(false);
    expect(offlineResult.expired).toBe(false);
    expect(offlineResult.user).toEqual(SAMPLE_USER);
    expect(await offlineSetup.sessionStorage.getValue()).not.toBeNull();

    const expiredFetch = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).endsWith("/authentication/me/")) {
        return jsonResponse({ code: "token_not_valid" }, 401);
      }
      return jsonResponse({ error: "Invalid refresh token" }, 400);
    }) as unknown as typeof fetch;

    const expiredSetup = setup({
      initialSession: {
        tokens: { access: "a1", refresh: "r1" },
        user: SAMPLE_USER,
      },
      fetchFn: expiredFetch,
    });

    const expiredResult = await expiredSetup.manager.syncMe();
    expect(expiredResult).toEqual({
      ok: false,
      user: null,
      expired: true,
      error: "Your session expired. Please sign in again.",
    });
    expect(await expiredSetup.sessionStorage.getValue()).toBeNull();
  });

  it("clears pending state only when matching auth tab closes", async () => {
    const { manager, pendingStorage } = setup({
      initialPending: { state: "s1", tabId: 42, createdAt: 1_000_000 },
    });

    await manager.handleTabRemoved(99);
    expect(await pendingStorage.getValue()).not.toBeNull();

    await manager.handleTabRemoved(42);
    expect(await pendingStorage.getValue()).toBeNull();
  });
});
