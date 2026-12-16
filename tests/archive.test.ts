import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, AuthExpiredError, createApiClient } from "@/lib/api/client";
import {
  archivePostRequest,
  isAuthorizedArchiveSender,
  mapArchiveError,
  POST_ARCHIVE_TIMEOUT_MS,
} from "@/lib/posts/archive";
import {
  createInstagramArchiveStore,
  IDLESS_STORY_AUTO_ARCHIVE_DELAY_MS,
  STORY_AUTO_ARCHIVE_DELAY_MS,
} from "@/entrypoints/instagram-archive/store";
import { normalizeAutoArchiveStories } from "@/lib/settings/auto-archive";


function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function buildClient(fetchFn: typeof fetch) {
  return createApiClient({
    baseUrl: "https://api.instarchiver.net",
    fetchFn,
    getAccessToken: async () => "access-token",
    refreshSession: async () => ({ access: "fresh", refresh: "fresh-r" }),
    onAuthExpired: async () => {},
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("archivePostRequest", () => {
  it("posts canonical URL with JSON Content-Type and resolves on any 2xx", async () => {
    const fetchFn = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(init?.method).toBe("POST");
      expect(headers.get("Content-Type")).toBe("application/json");
      expect(headers.get("Authorization")).toBe("Bearer access-token");
      expect(init?.body).toBe(
        JSON.stringify({ url: "https://www.instagram.com/p/Df4Cd5oH9Gv/" })
      );
      return jsonResponse({ id: 42, status: "pending" }, 202);
    }) as unknown as typeof fetch;

    await expect(
      archivePostRequest(buildClient(fetchFn), "https://www.instagram.com/p/Df4Cd5oH9Gv/")
    ).resolves.toBeUndefined();
    expect(POST_ARCHIVE_TIMEOUT_MS).toBe(65_000);
  });

  it("sends optional raw payload alongside canonical URL and rejects circular objects", async () => {
    const rawPayload = {
      pk: "4035036114023448895",
      mediaType: "image",
      owner: { id: "123", username: "alice" },
      media: [{ index: 0, mediaType: "image", imageUrl: "https://cdn.example.com/a.jpg" }],
    };

    const fetchFn = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.body).toBe(
        JSON.stringify({
          url: "https://www.instagram.com/p/Df_U_eYPYE_/",
          raw: rawPayload,
        })
      );
      return jsonResponse({ id: 7, status: "pending" }, 202);
    }) as unknown as typeof fetch;

    await expect(
      archivePostRequest(
        buildClient(fetchFn),
        "https://www.instagram.com/p/Df_U_eYPYE_/",
        undefined,
        rawPayload
      )
    ).resolves.toBeUndefined();

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const uncalledFetch = vi.fn() as unknown as typeof fetch;
    await expect(
      archivePostRequest(
        buildClient(uncalledFetch),
        "https://www.instagram.com/p/Df_U_eYPYE_/",
        undefined,
        circular
      )
    ).rejects.toMatchObject({
      status: 400,
      body: { raw: ["Invalid raw post payload."] },
    });
    expect(uncalledFetch).not.toHaveBeenCalled();
  });

  it("treats any 2xx as success, whatever the body", async () => {
    for (const res of [
      jsonResponse({ unexpected: true }, 200),
      jsonResponse(null, 201),
      new Response(null, { status: 204 }),
      new Response("ok", { status: 202 }),
    ]) {
      const fetchFn = vi.fn(async () => res) as unknown as typeof fetch;
      await expect(
        archivePostRequest(buildClient(fetchFn), "https://www.instagram.com/p/AbC/")
      ).resolves.toBeUndefined();
    }
  });
});

describe("mapArchiveError", () => {
  it("maps 400 field errors, 403, 404, 429 Retry-After, 5xx HTML, timeouts, and network errors", () => {
    expect(mapArchiveError(new AuthExpiredError())).toEqual({
      ok: false,
      code: "SESSION_EXPIRED",
      error: "Your session expired. Please sign in again.",
    });

    expect(
      mapArchiveError(
        new ApiError(400, "/instagram/posts/", {
          url: ["Only Instagram post and reel URLs are supported."],
        })
      )
    ).toEqual({
      ok: false,
      code: "INVALID_URL",
      error: "Only Instagram post and reel URLs are supported.",
    });

    expect(
      mapArchiveError(
        new ApiError(400, "/instagram/posts/", {
          raw: { media: { "0": { videoUrl: ["This field is required."] } } },
        })
      )
    ).toEqual({
      ok: false,
      error: "media.0.videoUrl: This field is required.",
    });

    expect(
      mapArchiveError(
        new ApiError(400, "/instagram/posts/", {
          raw: { media: { "0": { non_field_errors: ["Bad media"] } } },
        })
      )
    ).toEqual({
      ok: false,
      error: "media.0: Bad media",
    });

    expect(
      mapArchiveError(
        new ApiError(400, "/instagram/posts/", ["Provide at least one of url or raw."])
      )
    ).toEqual({
      ok: false,
      error: "Provide at least one of url or raw.",
    });

    expect(
      mapArchiveError(new ApiError(400, "/instagram/posts/", undefined), true)
    ).toEqual({
      ok: false,
      error: "Invalid raw post payload.",
    });

    expect(
      mapArchiveError(new ApiError(403, "/instagram/posts/", { detail: "Forbidden" }))
    ).toEqual({
      ok: false,
      code: "SESSION_EXPIRED",
      error: "Please sign in with Instarchiver first.",
    });

    expect(
      mapArchiveError(new ApiError(404, "/instagram/posts/", { detail: "Not found." }))
    ).toEqual({
      ok: false,
      error: "Not found.",
    });

    expect(
      mapArchiveError(new ApiError(429, "/instagram/posts/", undefined, "30"))
    ).toEqual({
      ok: false,
      code: "RATE_LIMITED",
      retryAfterSeconds: 30,
      error: "Too many requests. Please wait 30s and try again.",
    });

    expect(mapArchiveError(new ApiError(524, "/instagram/posts/", undefined))).toEqual({
      ok: false,
      error: "Could not fetch this post right now. Please try again.",
    });

    expect(
      mapArchiveError(new DOMException("The operation timed out", "TimeoutError"))
    ).toEqual({
      ok: false,
      error: "Request timed out. The post may still finish archiving in the background.",
    });

    expect(mapArchiveError(new TypeError("Failed to fetch"))).toEqual({
      ok: false,
      error: "Could not reach Instarchiver. Check your connection and try again.",
    });
  });
});

describe("isAuthorizedArchiveSender", () => {
  it("accepts popup and top-level Instagram tabs only", () => {
    expect(isAuthorizedArchiveSender({ id: "ext-1" }, "ext-1")).toBe(true);
    expect(
      isAuthorizedArchiveSender(
        { id: "ext-1", tab: { id: 2 }, frameId: 0, url: "https://www.instagram.com/p/AbC/" },
        "ext-1"
      )
    ).toBe(true);
    expect(
      isAuthorizedArchiveSender(
        { id: "ext-1", tab: { id: 2 }, frameId: 3, url: "https://www.instagram.com/p/AbC/" },
        "ext-1"
      )
    ).toBe(false);
    expect(
      isAuthorizedArchiveSender(
        { id: "ext-1", tab: { id: 2 }, frameId: 0, url: "https://evil.com/p/AbC/" },
        "ext-1"
      )
    ).toBe(false);
    expect(isAuthorizedArchiveSender({ id: "other" }, "ext-1")).toBe(false);
  });
});

describe("createInstagramArchiveStore", () => {
  it("manages v2 archive state per URL", async () => {
    const sampleMetadata = {
      source: "api_v1_media_info" as const,
      fetchedAt: "2026-11-29T12:00:00.000Z",
      url: "https://www.instagram.com/p/PRIV123/",
      id: "123_1",
      pk: "123",
      shortcode: "PRIV123",
      mediaType: "image" as const,
      productType: "feed",
      isPrivateAccount: true,
      takenAt: 1_700_000_000,
      takenAtIso: "2023-11-14T22:13:20.000Z",
      caption: "Private post",
      accessibilityCaption: null,
      owner: null,
      coauthors: [],
      metrics: {
        likeCount: 10,
        commentCount: 2,
        playCount: null,
        viewCount: null,
        reshareCount: null,
      },
      dimensions: { width: 1080, height: 1080 },
      location: null,
      music: null,
      taggedUsers: [],
      media: [],
      raw: {},
    };

    const inspectPostV2 = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: "Instagram session required" })
      .mockResolvedValueOnce({ ok: true, metadata: sampleMetadata })
      .mockResolvedValueOnce({ ok: true, metadata: sampleMetadata });

    const store = createInstagramArchiveStore({
      inspectPostV2,
      archiveProfile: vi.fn(),
    });

    store.syncAuthStatus({ authenticated: true, userId: 7 });
    store.setCurrentUrl("https://www.instagram.com/p/PRIV123/");

    await store.inspectUrlV2("https://www.instagram.com/p/PRIV123/");
    expect(store.getSnapshot().v2State).toEqual({
      status: "error",
      error: "Instagram session required",
    });

    store.clearV2Error("https://www.instagram.com/p/PRIV123/");
    expect(store.getSnapshot().v2State).toEqual({ status: "idle" });

    await store.inspectUrlV2("https://www.instagram.com/p/PRIV123/");
    expect(store.getSnapshot().v2State).toEqual({
      status: "success",
      metadata: sampleMetadata,
    });

    // Clicking v2 again after success re-fetches and re-logs metadata.
    await store.inspectUrlV2("https://www.instagram.com/p/PRIV123/");
    expect(inspectPostV2).toHaveBeenCalledTimes(3);

    // Hover state mirrors the per-URL v2 map and clears on logout.
    store.setCurrentUrl(null);
    store.setHoverTarget({ url: "https://www.instagram.com/p/PRIV123/", top: 200, left: 300 });
    expect(store.getSnapshot().hoverV2State).toEqual({
      status: "success",
      metadata: sampleMetadata,
    });

    store.syncAuthStatus({ authenticated: false, userId: null });
    expect(store.getSnapshot().v2State).toEqual({ status: "idle" });
    expect(store.getSnapshot().hoverV2State).toEqual({ status: "idle" });
    store.dispose();
  });

  it("stores v2 archive summary, surfaces SESSION_EXPIRED after clearSession, and guards stale switches", async () => {
    const sampleMetadata = {
      source: "api_v1_media_info" as const,
      fetchedAt: "2026-11-30T08:00:00.000Z",
      url: "https://www.instagram.com/p/PRIV123/",
      id: "123_1",
      pk: "123",
      shortcode: "PRIV123",
      mediaType: "image" as const,
      productType: "feed",
      isPrivateAccount: true,
      takenAt: 1_700_000_000,
      takenAtIso: "2023-11-14T22:13:20.000Z",
      caption: null,
      accessibilityCaption: null,
      owner: null,
      coauthors: [],
      metrics: {
        likeCount: null,
        commentCount: null,
        playCount: null,
        viewCount: null,
        reshareCount: null,
      },
      dimensions: { width: null, height: null },
      location: null,
      music: null,
      taggedUsers: [],
      media: [],
      raw: {},
    };

    let resolveSwitchOld!: (res: { ok: true; metadata: typeof sampleMetadata }) => void;
    let resolveSwitchNew!: (res: { ok: true; metadata: typeof sampleMetadata }) => void;
    let oldContextIsStale: (() => boolean) | undefined;

    const inspectPostV2 = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, metadata: sampleMetadata })
      .mockImplementationOnce(async () => {
        store.syncAuthStatus({ authenticated: false, userId: null });
        return { ok: false as const, code: "SESSION_EXPIRED" as const, error: "Expired" };
      })
      .mockImplementationOnce(async (_url, ctx) => {
        oldContextIsStale = ctx.isStale;
        return new Promise((resolve) => {
          resolveSwitchOld = resolve;
        });
      })
      .mockImplementationOnce(
        async () =>
          new Promise((resolve) => {
            resolveSwitchNew = resolve;
          })
      );

    const store = createInstagramArchiveStore({
      inspectPostV2,
      archiveProfile: vi.fn(),
    });

    store.syncAuthStatus({ authenticated: true, userId: 7 });
    store.setCurrentUrl("https://www.instagram.com/p/PRIV123/");
    await store.inspectUrlV2("https://www.instagram.com/p/PRIV123/");
    expect(store.getSnapshot().v2State).toEqual({
      status: "success",
      metadata: sampleMetadata,
    });

    // SESSION_EXPIRED race: auth status clears before inspectPostV2 returns.
    await store.inspectUrlV2("https://www.instagram.com/p/EXPIRED/");
    expect(store.getSnapshot().sessionExpiredNotice).toBe(
      "Session expired. Open Instarchiver to sign in again."
    );

    // Account switch mid-flight marks the old request stale without breaking the new user's lock.
    store.syncAuthStatus({ authenticated: true, userId: 7 });
    const oldPromise = store.inspectUrlV2("https://www.instagram.com/p/RACE/");
    store.syncAuthStatus({ authenticated: true, userId: 99 });
    expect(oldContextIsStale?.()).toBe(true);

    const newPromise = store.inspectUrlV2("https://www.instagram.com/p/RACE/");
    resolveSwitchOld({ ok: true, metadata: sampleMetadata });
    await oldPromise;
    expect(store.getSnapshot().v2State).toEqual({ status: "idle" });

    // New user's in-flight lock is still intact until its own promise resolves.
    await store.inspectUrlV2("https://www.instagram.com/p/RACE/");
    expect(inspectPostV2).toHaveBeenCalledTimes(4);

    resolveSwitchNew({ ok: true, metadata: sampleMetadata });
    await newPromise;
    store.setCurrentUrl("https://www.instagram.com/p/RACE/");
    expect(store.getSnapshot().v2State).toEqual({
      status: "success",
      metadata: sampleMetadata,
    });
    store.dispose();
  });

  function makeStoryMetadata(url: string, pk = "111") {
    return {
      source: "api_v1_media_info" as const,
      fetchedAt: "2026-12-16T00:00:00.000Z",
      url,
      id: pk,
      pk,
      shortcode: null,
      mediaType: "image" as const,
      productType: "story",
      isPrivateAccount: false,
      takenAt: 1_733_700_000,
      takenAtIso: "2024-12-09T00:40:00.000Z",
      caption: null,
      accessibilityCaption: null,
      owner: {
        id: "9",
        username: "alice",
        fullName: null,
        isPrivate: false,
        isVerified: false,
        profilePicUrl: null,
      },
      coauthors: [],
      metrics: {
        likeCount: null,
        commentCount: null,
        playCount: null,
        viewCount: null,
        reshareCount: null,
      },
      dimensions: { width: 1080, height: 1920 },
      location: null,
      music: null,
      taggedUsers: [],
      media: [],
      raw: {},
    };
  }

  it("auto-archives mediaId story URLs after settle delay when authenticated and visible, and ignores non-story routes", async () => {
    vi.useFakeTimers();
    const storyUrl1 = "https://www.instagram.com/stories/alice/111/";
    const storyUrl2 = "https://www.instagram.com/stories/alice/222/";
    const storyUrl3 = "https://www.instagram.com/stories/alice/333/";
    const inspectPostV2 = vi.fn(async (url: string) => ({
      ok: true as const,
      metadata: makeStoryMetadata(url),
    }));

    const store = createInstagramArchiveStore({
      inspectPostV2,
      archiveProfile: vi.fn(),
      initialPageVisible: false,
    });

    // Unauthenticated + hidden tab: does not trigger on story URL.
    store.setCurrentUrl(storyUrl1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(inspectPostV2).not.toHaveBeenCalled();

    // Auth hydrates while tab is still hidden: still waits until visible.
    store.syncAuthStatus({ authenticated: true, userId: 7 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(inspectPostV2).not.toHaveBeenCalled();

    // Non-story URLs never auto-archive even when authenticated and visible.
    store.setPageVisible(true);
    for (const nonStoryUrl of [
      "https://www.instagram.com/p/AbC/",
      "https://www.instagram.com/reel/AbC/",
      "https://www.instagram.com/stories/highlights/123/",
    ]) {
      store.setCurrentUrl(nonStoryUrl);
      await vi.advanceTimersByTimeAsync(2_000);
    }
    store.setCurrentUrl(null);
    store.setProfileUsername("alice");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(inspectPostV2).not.toHaveBeenCalled();

    // Opening a story while signed in and visible auto-archives after settle delay.
    store.setProfileUsername(null);
    store.setCurrentUrl(storyUrl1);
    await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS - 1);
    expect(inspectPostV2).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(inspectPostV2).toHaveBeenCalledTimes(1);
    expect(inspectPostV2).toHaveBeenLastCalledWith(storyUrl1, expect.any(Object));
    expect(store.getSnapshot().v2State.status).toBe("success");

    // Rapidly skipping through storyUrl2 cancels its timer and only archives storyUrl3.
    store.setCurrentUrl(storyUrl2);
    await vi.advanceTimersByTimeAsync(100);
    store.setCurrentUrl(storyUrl3);
    await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS);
    expect(inspectPostV2).toHaveBeenCalledTimes(2);
    expect(inspectPostV2).toHaveBeenLastCalledWith(storyUrl3, expect.any(Object));

    // Revisiting an already-archived mediaId story does not re-trigger auto-archive.
    store.setCurrentUrl(storyUrl1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(inspectPostV2).toHaveBeenCalledTimes(2);
    store.dispose();
  });

  it("does not re-trigger auto-archive after clearV2Error + visibility toggle, while allowing manual retry", async () => {
    vi.useFakeTimers();
    const storyUrl = "https://www.instagram.com/stories/alice/111/";
    const inspectPostV2 = vi
      .fn()
      .mockResolvedValueOnce({ ok: false as const, error: "Temporary failure" })
      .mockResolvedValueOnce({ ok: true as const, metadata: makeStoryMetadata(storyUrl) });

    const store = createInstagramArchiveStore({
      inspectPostV2,
      archiveProfile: vi.fn(),
    });

    store.syncAuthStatus({ authenticated: true, userId: 7 });
    store.setCurrentUrl(storyUrl);
    await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS);
    expect(store.getSnapshot().v2State).toEqual({
      status: "error",
      error: "Temporary failure",
    });

    store.clearV2Error(storyUrl);
    store.setPageVisible(false);
    store.setPageVisible(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(inspectPostV2).toHaveBeenCalledTimes(1);

    // Manual retry still works.
    await store.inspectUrlV2(storyUrl);
    expect(inspectPostV2).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().v2State.status).toBe("success");
    store.dispose();
  });

  it("handles id-less story settle delay, replaceState dedupe, and stale completion cleanup", async () => {
    vi.useFakeTimers();
    const idlessUrl = "https://www.instagram.com/stories/alice/";
    const resolvedUrl = "https://www.instagram.com/stories/alice/111/";
    const otherStoryUrl = "https://www.instagram.com/stories/alice/222/";

    let resolveIdless!: (res: { ok: true; metadata: ReturnType<typeof makeStoryMetadata> }) => void;
    let resolveStale!: (res: { ok: true; metadata: ReturnType<typeof makeStoryMetadata> }) => void;

    const inspectPostV2 = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveIdless = resolve;
          })
      )
      .mockResolvedValueOnce({
        ok: true as const,
        metadata: makeStoryMetadata(otherStoryUrl, "222"),
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStale = resolve;
          })
      );

    const store = createInstagramArchiveStore({
      inspectPostV2,
      archiveProfile: vi.fn(),
    });

    store.syncAuthStatus({ authenticated: true, userId: 7 });
    store.setCurrentUrl(idlessUrl);

    // Duplicate syncAuthStatus with same user must not reset the pending id-less timer.
    await vi.advanceTimersByTimeAsync(500);
    store.syncAuthStatus({ authenticated: true, userId: 7 });
    await vi.advanceTimersByTimeAsync(IDLESS_STORY_AUTO_ARCHIVE_DELAY_MS - 500 - 1);
    expect(inspectPostV2).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(inspectPostV2).toHaveBeenCalledTimes(1);
    expect(inspectPostV2).toHaveBeenLastCalledWith(idlessUrl, expect.any(Object));

    // If Instagram replaceStates to resolvedUrl while id-less is in flight, resolving id-less caches resolvedUrl and cancels duplicate timer.
    store.setCurrentUrl(resolvedUrl);
    resolveIdless({ ok: true, metadata: makeStoryMetadata(resolvedUrl, "111") });
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getSnapshot().v2State.status).toBe("success");

    await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS + 100);
    expect(inspectPostV2).toHaveBeenCalledTimes(1);

    // Leaving and revisiting idlessUrl starts fresh instead of showing stale OK.
    store.setCurrentUrl(otherStoryUrl);
    await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS);
    expect(inspectPostV2).toHaveBeenCalledTimes(2);

    store.setCurrentUrl(idlessUrl);
    expect(store.getSnapshot().v2State).toEqual({ status: "idle" });

    // Stale id-less completion after navigating to non-story URL does not repopulate idlessUrl.
    await vi.advanceTimersByTimeAsync(IDLESS_STORY_AUTO_ARCHIVE_DELAY_MS);
    expect(inspectPostV2).toHaveBeenCalledTimes(3);
    store.setCurrentUrl("https://www.instagram.com/");
    resolveStale({ ok: true, metadata: makeStoryMetadata("https://www.instagram.com/stories/alice/333/", "333") });
    await Promise.resolve();
    await Promise.resolve();

    store.setCurrentUrl(idlessUrl);
    expect(store.getSnapshot().v2State).toEqual({ status: "idle" });
    store.dispose();
  });

  it("cancels id-less timer when replaced by mediaId URL before firing and preserves in-flight resolved URL state", async () => {
    vi.useFakeTimers();
    const idlessUrl = "https://www.instagram.com/stories/alice/";
    const resolvedUrl = "https://www.instagram.com/stories/alice/111/";

    let resolveIdless!: (res: { ok: true; metadata: ReturnType<typeof makeStoryMetadata> }) => void;
    let resolveMedia!: (res: { ok: false; error: string }) => void;

    const inspectPostV2 = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, metadata: makeStoryMetadata(resolvedUrl, "111") })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveIdless = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveMedia = resolve;
          })
      );

    const store = createInstagramArchiveStore({
      inspectPostV2,
      archiveProfile: vi.fn(),
    });

    store.syncAuthStatus({ authenticated: true, userId: 7 });
    store.setCurrentUrl(idlessUrl);
    await vi.advanceTimersByTimeAsync(200);

    // Replace before id-less fires: only resolvedUrl runs.
    store.setCurrentUrl(resolvedUrl);
    await vi.advanceTimersByTimeAsync(IDLESS_STORY_AUTO_ARCHIVE_DELAY_MS);
    expect(inspectPostV2).toHaveBeenCalledTimes(1);
    expect(inspectPostV2).toHaveBeenCalledWith(resolvedUrl, expect.any(Object));

    // When id-less finishes after resolvedUrl is already in flight, it must not clobber loading state.
    const bobIdless = "https://www.instagram.com/stories/bob/";
    const bobMedia = "https://www.instagram.com/stories/bob/222/";
    store.setCurrentUrl(bobIdless);
    await vi.advanceTimersByTimeAsync(IDLESS_STORY_AUTO_ARCHIVE_DELAY_MS);
    store.setCurrentUrl(bobMedia);
    await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS);
    expect(store.getSnapshot().v2State).toEqual({ status: "loading" });

    resolveIdless({ ok: true, metadata: makeStoryMetadata(bobMedia, "222") });
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getSnapshot().v2State).toEqual({ status: "loading" });

    resolveMedia({ ok: false, error: "Backend error" });
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getSnapshot().v2State).toEqual({ status: "error", error: "Backend error" });
    store.dispose();
  });

  it("enforces rate-limit cooldown, quota pause, session-expired pause, consecutive failure pause, and dispose guard", async () => {
    vi.useFakeTimers();
    let resolveOlder!: (res: { ok: true; metadata: ReturnType<typeof makeStoryMetadata> }) => void;
    let resolveNewer!: (res: {
      ok: false;
      code: "RATE_LIMITED";
      retryAfterSeconds: number;
      error: string;
    }) => void;

    const inspectPostV2 = vi
      .fn()
      // 1 & 2: out-of-order older ok vs newer 429 with retryAfterSeconds=30
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOlder = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveNewer = resolve;
          })
      )
      // 3: after 30s cooldown, succeeds
      .mockResolvedValueOnce({
        ok: true as const,
        metadata: makeStoryMetadata("https://www.instagram.com/stories/alice/3/", "3"),
      })
      // 4: 429 without retryAfterSeconds (24h quota pause)
      .mockResolvedValueOnce({
        ok: false as const,
        code: "RATE_LIMITED" as const,
        error: "Daily limit reached",
      })
      // 5: manual retry clears quota pause
      .mockResolvedValueOnce({
        ok: true as const,
        metadata: makeStoryMetadata("https://www.instagram.com/stories/alice/4/", "4"),
      })
      // 6..10: 5 consecutive errors pause auto-archive
      .mockResolvedValueOnce({ ok: false as const, error: "err 1" })
      .mockResolvedValueOnce({ ok: false as const, error: "err 2" })
      .mockResolvedValueOnce({ ok: false as const, error: "err 3" })
      .mockResolvedValueOnce({ ok: false as const, error: "err 4" })
      .mockResolvedValueOnce({ ok: false as const, error: "err 5" })
      // 11: manual retry clears failure pause
      .mockResolvedValueOnce({
        ok: true as const,
        metadata: makeStoryMetadata("https://www.instagram.com/stories/alice/10/", "10"),
      })
      // 12: SESSION_EXPIRED pauses auto-archive immediately
      .mockResolvedValueOnce({
        ok: false as const,
        code: "SESSION_EXPIRED" as const,
        error: "Forbidden",
      });

    const store = createInstagramArchiveStore({
      inspectPostV2,
      archiveProfile: vi.fn(),
    });

    store.syncAuthStatus({ authenticated: true, userId: 7 });

    // Start story 1, advance to story 2 before story 1 finishes.
    store.setCurrentUrl("https://www.instagram.com/stories/alice/1/");
    await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS);
    store.setCurrentUrl("https://www.instagram.com/stories/alice/2/");
    await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS);

    // Story 2 hits 429 (30s); story 1 then resolves ok out-of-order and must NOT wipe cooldown.
    resolveNewer({
      ok: false,
      code: "RATE_LIMITED",
      retryAfterSeconds: 30,
      error: "Too many requests",
    });
    await Promise.resolve();
    await Promise.resolve();

    resolveOlder({
      ok: true,
      metadata: makeStoryMetadata("https://www.instagram.com/stories/alice/1/", "1"),
    });
    await Promise.resolve();
    await Promise.resolve();

    store.setCurrentUrl("https://www.instagram.com/stories/alice/3/");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(inspectPostV2).toHaveBeenCalledTimes(2);

    // After 30s cooldown, navigating triggers auto-archive again (call #3).
    await vi.advanceTimersByTimeAsync(20_000);
    store.setCurrentUrl("https://www.instagram.com/stories/alice/30/");
    await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS);
    expect(inspectPostV2).toHaveBeenCalledTimes(3);

    // Call #4: 429 without retryAfterSeconds pauses indefinitely until manual success or auth change.
    store.setCurrentUrl("https://www.instagram.com/stories/alice/4/");
    await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS);
    expect(inspectPostV2).toHaveBeenCalledTimes(4);

    store.setCurrentUrl("https://www.instagram.com/stories/alice/5/");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(inspectPostV2).toHaveBeenCalledTimes(4);

    // Manual retry succeeds (#5) and lifts pause.
    await store.inspectUrlV2("https://www.instagram.com/stories/alice/4/");
    expect(inspectPostV2).toHaveBeenCalledTimes(5);

    // Calls #6..#10: 5 consecutive failures pause auto-archive.
    for (let i = 6; i <= 10; i += 1) {
      store.setCurrentUrl(`https://www.instagram.com/stories/alice/${i}/`);
      await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS);
    }
    expect(inspectPostV2).toHaveBeenCalledTimes(10);

    store.setCurrentUrl("https://www.instagram.com/stories/alice/11/");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(inspectPostV2).toHaveBeenCalledTimes(10);

    // Manual success (#11) resets failure counter.
    await store.inspectUrlV2("https://www.instagram.com/stories/alice/10/");
    expect(inspectPostV2).toHaveBeenCalledTimes(11);

    // Call #12: SESSION_EXPIRED pauses auto-archive immediately even without authStorage event.
    store.setCurrentUrl("https://www.instagram.com/stories/alice/12/");
    await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS);
    expect(inspectPostV2).toHaveBeenCalledTimes(12);
    expect(store.getSnapshot().sessionExpiredNotice).toBe(
      "Session expired. Open Instarchiver to sign in again."
    );

    store.setCurrentUrl("https://www.instagram.com/stories/alice/13/");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(inspectPostV2).toHaveBeenCalledTimes(12);

    // Re-login clears pause, and dispose() stops all future scheduling.
    store.syncAuthStatus({ authenticated: true, userId: 99 });
    store.setCurrentUrl("https://www.instagram.com/stories/alice/14/");
    store.dispose();
    store.setPageVisible(false);
    store.setPageVisible(true);
    store.setCurrentUrl("https://www.instagram.com/stories/alice/15/");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(inspectPostV2).toHaveBeenCalledTimes(12);
  });

  it("respects initialAutoArchiveStories and setAutoArchiveStories while preserving manual archiving and cooldowns", async () => {
    vi.useFakeTimers();
    const story1 = "https://www.instagram.com/stories/alice/101/";
    const story2 = "https://www.instagram.com/stories/alice/102/";
    const story3 = "https://www.instagram.com/stories/alice/103/";

    const inspectPostV2 = vi
      .fn()
      // Manual archive on story1 while auto-archive is OFF
      .mockResolvedValueOnce({ ok: true as const, metadata: makeStoryMetadata(story1, "101") })
      // Auto-archive on story2 once toggled ON
      .mockResolvedValueOnce({ ok: true as const, metadata: makeStoryMetadata(story2, "102") })
      // 429 with Retry-After: 30s on story3
      .mockResolvedValueOnce({
        ok: false as const,
        code: "RATE_LIMITED" as const,
        retryAfterSeconds: 30,
        error: "Rate limited",
      })
      // 5 consecutive errors to trigger autoArchivePaused
      .mockResolvedValueOnce({ ok: false as const, error: "err 1" })
      .mockResolvedValueOnce({ ok: false as const, error: "err 2" })
      .mockResolvedValueOnce({ ok: false as const, error: "err 3" })
      .mockResolvedValueOnce({ ok: false as const, error: "err 4" })
      .mockResolvedValueOnce({ ok: false as const, error: "err 5" })
      // Auto-archive after cycling OFF -> ON clears pause
      .mockResolvedValueOnce({
        ok: true as const,
        metadata: makeStoryMetadata("https://www.instagram.com/stories/alice/110/", "110"),
      });

    const store = createInstagramArchiveStore({
      inspectPostV2,
      archiveProfile: vi.fn(),
      initialAutoArchiveStories: false,
    });

    store.syncAuthStatus({ authenticated: true, userId: 7 });
    store.setCurrentUrl(story1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(inspectPostV2).not.toHaveBeenCalled();

    // Manual archive works even while auto-archive is disabled.
    await store.inspectUrlV2(story1);
    expect(inspectPostV2).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().v2State.status).toBe("success");

    // Enabling auto-archive does not duplicate story1, and disabling cancels pending timer on story2.
    store.setAutoArchiveStories(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(inspectPostV2).toHaveBeenCalledTimes(1);

    store.setCurrentUrl(story2);
    await vi.advanceTimersByTimeAsync(100);
    store.setAutoArchiveStories(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(inspectPostV2).toHaveBeenCalledTimes(1);

    // Re-enabling schedules auto-archive for the currently viewed story2.
    store.setAutoArchiveStories(true);
    await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS);
    expect(inspectPostV2).toHaveBeenCalledTimes(2);
    expect(inspectPostV2).toHaveBeenLastCalledWith(story2, expect.any(Object));

    // Cycling OFF -> ON still respects active Retry-After cooldown.
    store.setCurrentUrl(story3);
    await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS);
    expect(inspectPostV2).toHaveBeenCalledTimes(3);

    store.setCurrentUrl("https://www.instagram.com/stories/alice/104/");
    store.setAutoArchiveStories(false);
    store.setAutoArchiveStories(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(inspectPostV2).toHaveBeenCalledTimes(3);

    // Wait out Retry-After, then trigger 5 consecutive failures so autoArchivePaused=true.
    await vi.advanceTimersByTimeAsync(20_000);
    for (let i = 105; i <= 109; i += 1) {
      store.setCurrentUrl(`https://www.instagram.com/stories/alice/${i}/`);
      await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS);
    }
    expect(inspectPostV2).toHaveBeenCalledTimes(8);

    // Cycling OFF -> ON clears autoArchivePaused and resumes auto-archiving.
    store.setCurrentUrl("https://www.instagram.com/stories/alice/110/");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(inspectPostV2).toHaveBeenCalledTimes(8);

    store.setAutoArchiveStories(false);
    store.setAutoArchiveStories(true);
    await vi.advanceTimersByTimeAsync(STORY_AUTO_ARCHIVE_DELAY_MS);
    expect(inspectPostV2).toHaveBeenCalledTimes(9);
    store.dispose();
  });
});

describe("normalizeAutoArchiveStories", () => {
  it("keeps boolean values and falls back to true for missing or invalid values", () => {
    expect(normalizeAutoArchiveStories(true)).toBe(true);
    expect(normalizeAutoArchiveStories(false)).toBe(false);
    expect(normalizeAutoArchiveStories("false")).toBe(true);
    expect(normalizeAutoArchiveStories(0)).toBe(true);
    expect(normalizeAutoArchiveStories(null)).toBe(true);
    expect(normalizeAutoArchiveStories(undefined)).toBe(true);
  });
});
