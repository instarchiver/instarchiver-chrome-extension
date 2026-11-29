import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, AuthExpiredError, createApiClient } from "@/lib/api/client";
import {
  archivePostRequest,
  isAuthorizedArchiveSender,
  mapArchiveError,
  POST_ARCHIVE_TIMEOUT_MS,
} from "@/lib/posts/archive";
import { createInstagramArchiveStore } from "@/entrypoints/instagram-archive/store";

import type { ArchivePostResponse } from "@/lib/posts/types";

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
  it("posts canonical URL with JSON Content-Type and maps 201 and 200 responses", async () => {
    const fetchFn = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(init?.method).toBe("POST");
      expect(headers.get("Content-Type")).toBe("application/json");
      expect(headers.get("Authorization")).toBe("Bearer access-token");
      expect(init?.body).toBe(
        JSON.stringify({ url: "https://www.instagram.com/p/Df4Cd5oH9Gv/" })
      );
      return jsonResponse(
        { id: "4032984317144584623", user: { username: "m.wahyyu.28" } },
        201
      );
    }) as unknown as typeof fetch;

    const createdResult = await archivePostRequest(
      buildClient(fetchFn),
      "https://www.instagram.com/p/Df4Cd5oH9Gv/",
      "https://instarchiver.net/"
    );
    expect(createdResult).toEqual({
      created: true,
      post: {
        id: "4032984317144584623",
        username: "m.wahyyu.28",
        postUrl: "https://instarchiver.net/posts/4032984317144584623",
      },
    });

    const existingFetch = vi.fn(async () =>
      jsonResponse({ id: "4032984317144584623", user: null }, 200)
    ) as unknown as typeof fetch;
    const existingResult = await archivePostRequest(
      buildClient(existingFetch),
      "https://www.instagram.com/p/Df4Cd5oH9Gv/",
      "https://instarchiver.net"
    );
    expect(existingResult).toEqual({
      created: false,
      post: {
        id: "4032984317144584623",
        username: "",
        postUrl: "https://instarchiver.net/posts/4032984317144584623",
      },
    });
    expect(POST_ARCHIVE_TIMEOUT_MS).toBe(65_000);
  });

  it("rejects dot-segment or whitespace post IDs", async () => {
    for (const badId of ["..", "   ", "bad/id", ""]) {
      const fetchFn = vi.fn(async () => jsonResponse({ id: badId }, 201)) as unknown as typeof fetch;
      await expect(
        archivePostRequest(
          buildClient(fetchFn),
          "https://www.instagram.com/p/AbC/",
          "https://instarchiver.net"
        )
      ).rejects.toBeInstanceOf(ApiError);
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
  it("preserves per-URL archive state across modal close/reopen and clears on logout or user switch", async () => {
    let resolveArchive!: (res: {
      ok: true;
      created: boolean;
      post: { id: string; username: string; postUrl: string };
    }) => void;

    const store = createInstagramArchiveStore({
      sendArchiveMessage: vi.fn(
        () =>
          new Promise<ArchivePostResponse>((resolve) => {
            resolveArchive = resolve;
          })
      ),
    });

    store.syncAuthStatus({ authenticated: true, userId: 7 });
    store.setCurrentUrl("https://www.instagram.com/p/ABC/");

    const pendingPromise = store.archiveUrl("https://www.instagram.com/p/ABC/");
    expect(store.getSnapshot().urlState).toEqual({ status: "loading" });

    // Close modal (navigates to /), then finish request while unmounted.
    store.setCurrentUrl(null);
    resolveArchive({
      ok: true,
      created: true,
      post: {
        id: "123",
        username: "alice",
        postUrl: "https://instarchiver.net/posts/123",
      },
    });
    await pendingPromise;

    // Reopen the post URL: archived result is still present.
    store.setCurrentUrl("https://www.instagram.com/p/ABC/");
    expect(store.getSnapshot().urlState).toEqual({
      status: "success",
      created: true,
      post: {
        id: "123",
        username: "alice",
        postUrl: "https://instarchiver.net/posts/123",
      },
    });

    // Hover state reads the same per-URL map and clears on logout.
    store.setCurrentUrl(null);
    store.setHoverTarget({ url: "https://www.instagram.com/p/ABC/", top: 20, left: 300 });
    expect(store.getSnapshot().hoverUrlState).toEqual({
      status: "success",
      created: true,
      post: {
        id: "123",
        username: "alice",
        postUrl: "https://instarchiver.net/posts/123",
      },
    });

    // Switch user -> clears cached state and hover target.
    store.syncAuthStatus({ authenticated: true, userId: 99 });
    expect(store.getSnapshot().urlState).toEqual({ status: "idle" });
    expect(store.getSnapshot().hoverTarget).toBeNull();
    store.dispose();
  });

  it("shows temporary notice on SESSION_EXPIRED and catches extension context invalidation", async () => {
    vi.useFakeTimers();
    const onVisibilityChange = vi.fn();

    const store = createInstagramArchiveStore({
      sendArchiveMessage: vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          code: "SESSION_EXPIRED",
          error: "Expired",
        })
        .mockRejectedValueOnce(new Error("Extension context invalidated")),
      onVisibilityChange,
    });

    store.syncAuthStatus({ authenticated: true, userId: 7 });
    store.setCurrentUrl("https://www.instagram.com/p/ABC/");

    await store.archiveUrl("https://www.instagram.com/p/ABC/");
    expect(store.getSnapshot().sessionExpiredNotice).toBe(
      "Session expired. Open Instarchiver to sign in again."
    );

    vi.advanceTimersByTime(5_000);
    expect(store.getSnapshot().sessionExpiredNotice).toBeNull();
    expect(onVisibilityChange).toHaveBeenCalled();

    await store.archiveUrl("https://www.instagram.com/p/DEF/");
    store.setCurrentUrl("https://www.instagram.com/p/DEF/");
    expect(store.getSnapshot().urlState).toEqual({
      status: "error",
      error: "Extension was reloaded. Refresh the page and try again.",
    });
    store.dispose();
  });
});
