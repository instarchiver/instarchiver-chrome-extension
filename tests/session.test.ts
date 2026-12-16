import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthExpiredError } from "@/lib/api/client";
import { createSessionManager, type StorageSlot } from "@/lib/auth/session";
import type { AuthSession, AuthStatus, AuthUser, PendingAuth } from "@/lib/auth/types";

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
  keepAlive,
  keepAliveIntervalMs,
}: {
  initialSession?: AuthSession | null;
  initialPending?: PendingAuth | null;
  fetchFn?: typeof fetch;
  createTab?: (url: string) => Promise<{ id?: number }>;
  keepAlive?: () => Promise<unknown>;
  keepAliveIntervalMs?: number;
} = {}) {
  const sessionStorage = createMemorySlot<AuthSession | null>(initialSession);
  const statusStorage = createMemorySlot<AuthStatus>(
    initialSession
      ? { authenticated: true, userId: initialSession.user.id }
      : { authenticated: false, userId: null }
  );
  const pendingStorage = createMemorySlot<PendingAuth | null>(initialPending);
  let nowMs = 1_000_000;

  const manager = createSessionManager({
    sessionStorage,
    statusStorage,
    pendingStorage,
    createTab,
    runtimeId: "ext-id",
    siteUrl: "https://instarchiver.net",
    siteOrigin: "https://instarchiver.net",
    apiBaseUrl: "https://api.instarchiver.net",
    fetchFn,
    now: () => nowMs,
    keepAlive,
    keepAliveIntervalMs,
  });

  return {
    manager,
    sessionStorage,
    statusStorage,
    pendingStorage,
    createTab,
    advanceTime: (ms: number) => {
      nowMs += ms;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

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

  it("syncs authStatusStorage across startup backfill, login, and logout", async () => {
    const fetchFn = vi.fn(async () => jsonResponse(SAMPLE_USER)) as unknown as typeof fetch;
    const { manager, sessionStorage, statusStorage, pendingStorage } = setup({
      fetchFn,
    });

    await statusStorage.setValue({ authenticated: false, userId: null });
    await sessionStorage.setValue({
      tokens: { access: "a1", refresh: "r1" },
      user: SAMPLE_USER,
    });
    await manager.syncAuthStatus();
    expect(await statusStorage.getValue()).toEqual({ authenticated: true, userId: 7 });

    await statusStorage.setValue({ authenticated: false, userId: null });
    expect(await manager.getAuthStatus()).toEqual({ authenticated: true, userId: 7 });
    expect(await statusStorage.getValue()).toEqual({ authenticated: true, userId: 7 });

    await manager.logout();
    expect(await statusStorage.getValue()).toEqual({ authenticated: false, userId: null });

    await pendingStorage.setValue({ state: "s1", tabId: 42, createdAt: 1_000_000 });
    const loginResult = await manager.completeLogin(
      { state: "s1", tokens: { access: "a2", refresh: "r2" } },
      {
        id: "ext-id",
        tab: { id: 42 },
        frameId: 0,
        url: "https://instarchiver.net/extensions/chrome/auth",
      }
    );
    expect(loginResult).toEqual({ ok: true });
    expect(await statusStorage.getValue()).toEqual({ authenticated: true, userId: 7 });
  });

  it("deduplicates concurrent archivePost calls, pings keepAlive, and isolates logout", async () => {
    vi.useFakeTimers();
    let resolveFetch!: (res: Response) => void;
    let markStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const keepAlive = vi.fn(async () => ({ os: "linux" }));

    const fetchFn = vi.fn(() => {
      markStarted();
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      });
    }) as unknown as typeof fetch;

    const { manager } = setup({
      initialSession: {
        tokens: { access: "a1", refresh: "r1" },
        user: SAMPLE_USER,
      },
      fetchFn,
      keepAlive,
      keepAliveIntervalMs: 1_000,
    });

    expect(await manager.archivePost("https://www.instagram.com/stories/a/1/")).toEqual({
      ok: false,
      code: "INVALID_URL",
      error: "Enter a valid Instagram post or reel URL.",
    });

    const p1 = manager.archivePost("https://instagram.com/p/C_abc123?utm_source=ig");
    const p2 = manager.archivePost("https://www.instagram.com/p/C_abc123/");
    await fetchStarted;

    await vi.advanceTimersByTimeAsync(2_500);
    expect(keepAlive).toHaveBeenCalledTimes(2);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    resolveFetch(jsonResponse({ id: 42, status: "pending" }, 202));
    await expect(Promise.all([p1, p2])).resolves.toEqual([{ ok: true }, { ok: true }]);

    // Interval should be cleared once all requests settle.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(keepAlive).toHaveBeenCalledTimes(2);
  });

  it("aborts in-flight archivePost on logout without letting stale epoch wipe new login", async () => {
    let capturedSignal: AbortSignal | undefined;
    let markStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const fetchFn = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      markStarted();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    }) as unknown as typeof fetch;

    const { manager } = setup({
      initialSession: {
        tokens: { access: "a1", refresh: "r1" },
        user: SAMPLE_USER,
      },
      fetchFn,
    });

    const archivePromise = manager.archivePost("https://www.instagram.com/p/C_abc123/");
    await fetchStarted;
    await manager.logout();

    expect(capturedSignal?.aborted).toBe(true);
    await expect(archivePromise).resolves.toEqual({
      ok: false,
      code: "SESSION_EXPIRED",
      error: "Session changed. Please sign in again.",
    });
  });

  it("forwards valid raw payloads, rejects non-object raw payloads, and isolates raw/url dedup", async () => {
    let resolveUrlFetch!: (res: Response) => void;
    let resolveRawFetch!: (res: Response) => void;
    const fetchFn = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveUrlFetch = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveRawFetch = resolve;
          })
      ) as unknown as typeof fetch;

    const { manager } = setup({
      initialSession: {
        tokens: { access: "a1", refresh: "r1" },
        user: SAMPLE_USER,
      },
      fetchFn,
    });

    await expect(
      manager.archivePost("https://www.instagram.com/p/C_abc123/", "bad-raw")
    ).resolves.toEqual({
      ok: false,
      error: "Invalid raw post payload.",
    });
    await expect(
      manager.archivePost("https://www.instagram.com/p/C_abc123/", [])
    ).resolves.toEqual({
      ok: false,
      error: "Invalid raw post payload.",
    });
    expect(fetchFn).not.toHaveBeenCalled();

    const rawPayload = {
      pk: "4035036114023448895",
      mediaType: "image",
      owner: { id: "123", username: "alice" },
      media: [{ index: 0, mediaType: "image", imageUrl: "https://cdn.example.com/a.jpg" }],
    };

    const urlPromise = manager.archivePost("https://www.instagram.com/p/C_abc123/");
    const rawPromise = manager.archivePost("https://www.instagram.com/p/C_abc123/", rawPayload);
    await vi.waitFor(() => {
      expect(fetchFn).toHaveBeenCalledTimes(2);
    });

    const rawCallInit = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[1][1] as RequestInit;
    expect(rawCallInit.body).toBe(
      JSON.stringify({
        url: "https://www.instagram.com/p/C_abc123/",
        raw: rawPayload,
      })
    );

    resolveUrlFetch(jsonResponse({ id: 1, status: "pending" }, 202));
    resolveRawFetch(jsonResponse({ id: 2, status: "pending" }, 202));

    await expect(urlPromise).resolves.toEqual({ ok: true });
    await expect(rawPromise).resolves.toEqual({ ok: true });
  });

  it("posts story payloads to /instagram/stories/ and rejects non-object payloads", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({ id: 3, status: "pending" }, 202)
    ) as unknown as typeof fetch;
    const { manager } = setup({
      initialSession: { tokens: { access: "a1", refresh: "r1" }, user: SAMPLE_USER },
      fetchFn,
    });

    await expect(manager.archiveStory("bad")).resolves.toEqual({
      ok: false,
      error: "Invalid raw story payload.",
    });
    expect(fetchFn).not.toHaveBeenCalled();

    const story = { pk: "4042413367862440740", productType: "story", mediaType: "image" };
    await expect(manager.archiveStory(story)).resolves.toEqual({ ok: true });
    const [url, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(String(url)).toBe("https://api.instarchiver.net/instagram/stories/");
    expect((init as RequestInit).method).toBe("POST");
    expect((init as RequestInit).body).toBe(JSON.stringify({ raw: story }));
  });

  it("deduplicates concurrent archiveStory calls when one pk includes a userId suffix", async () => {
    let resolveFetch!: (res: Response) => void;
    let markStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const fetchFn = vi.fn(() => {
      markStarted();
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      });
    }) as unknown as typeof fetch;

    const { manager } = setup({
      initialSession: { tokens: { access: "a1", refresh: "r1" }, user: SAMPLE_USER },
      fetchFn,
    });

    const p1 = manager.archiveStory({
      pk: "4042413367862440740_999",
      productType: "story",
      mediaType: "image",
    });
    const p2 = manager.archiveStory({
      pk: "4042413367862440740",
      productType: "story",
      mediaType: "image",
    });
    await fetchStarted;
    expect(fetchFn).toHaveBeenCalledTimes(1);

    resolveFetch(jsonResponse({ id: 4, status: "pending" }, 202));
    await expect(Promise.all([p1, p2])).resolves.toEqual([{ ok: true }, { ok: true }]);
  });
});
