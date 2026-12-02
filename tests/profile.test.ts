import { describe, expect, it, vi } from "vitest";
import { createInstagramArchiveStore } from "@/entrypoints/instagram-archive/store";
import { collectPostLinks } from "@/lib/instagram/hover";
import { runProfileArchive, type ProfileArchiveItemResult } from "@/lib/instagram/profile";

const post = (code: string) => `https://www.instagram.com/p/${code}/`;

// Each scroll reveals the next batch, like Instagram's lazy-loaded grid.
function fakeGrid(batches: string[][]) {
  let loaded = 1;
  return {
    collectPostUrls: vi.fn(() => batches.slice(0, loaded).flat()),
    scrollToBottom: vi.fn(() => {
      loaded += 1;
    }),
  };
}

const fast = { scrollDelayMs: 0, postDelayMs: 0 };

describe("collectPostLinks", () => {
  it("returns canonical post URLs and skips other links", () => {
    const anchors = ["/alice/p/AAA/", "/reel/BBB/", "/alice/", "/explore/"].map((href) => ({
      href: `https://www.instagram.com${href}`,
      getAttribute: () => href,
      querySelector: () => null,
    }));
    const root = { querySelectorAll: () => anchors } as unknown as ParentNode;
    expect(collectPostLinks(root)).toEqual([
      { url: "https://www.instagram.com/alice/p/AAA/", element: anchors[0] },
      { url: "https://www.instagram.com/reel/BBB/", element: anchors[1] },
    ]);
  });
});

describe("runProfileArchive", () => {
  it("scrolls until the grid stops growing and archives each post once", async () => {
    // BBB shows up twice under two URL forms, as the profile grid does.
    const grid = fakeGrid([[post("AAA"), "https://www.instagram.com/alice/p/BBB/"], [post("BBB"), post("CCC")]]);
    const archive = vi.fn(async (url: string): Promise<ProfileArchiveItemResult> =>
      url.includes("CCC") ? { ok: false, error: "boom" } : { ok: true, created: url.includes("AAA") }
    );
    const onProgress = vi.fn();
    const focusPost = vi.fn();
    const onPostStatus = vi.fn();

    const result = await runProfileArchive({
      ...grid,
      ...fast,
      archive,
      onProgress,
      focusPost,
      onPostStatus,
      maxIdleScrolls: 2,
    });

    expect(archive.mock.calls.map(([url]) => url)).toEqual([
      post("AAA"),
      "https://www.instagram.com/alice/p/BBB/",
      post("CCC"),
    ]);
    expect(result).toEqual({
      status: "done",
      counts: { processed: 3, total: null, created: 1, existing: 1, failed: 1 },
    });
    expect(onProgress).toHaveBeenLastCalledWith(result.counts);
    expect(focusPost.mock.calls).toEqual(archive.mock.calls);
    const userBBB = "https://www.instagram.com/alice/p/BBB/";
    expect(onPostStatus.mock.calls).toEqual([
      [post("AAA"), "queued"],
      [userBBB, "queued"],
      [post("AAA"), "archiving"],
      [post("AAA"), "created", undefined],
      [userBBB, "archiving"],
      [userBBB, "existing", undefined],
      [post("CCC"), "queued"],
      [post("CCC"), "archiving"],
      [post("CCC"), "failed", "boom"],
    ]);
    // One scroll reveals batch 2, then 2 scrolls find nothing new and the run ends.
    expect(grid.scrollToBottom).toHaveBeenCalledTimes(3);
  });

  it("stops on rate limit, on repeated failures, and when aborted", async () => {
    const rateLimited = await runProfileArchive({
      ...fakeGrid([[post("AAA"), post("BBB")]]),
      ...fast,
      archive: async () => ({ ok: false, code: "RATE_LIMITED", error: "limit" }),
    });
    expect(rateLimited).toMatchObject({ status: "error", code: "RATE_LIMITED", error: "limit" });
    expect(rateLimited.counts.processed).toBe(1);

    const failing = await runProfileArchive({
      ...fakeGrid([["A1", "A2", "A3", "A4"].map(post)]),
      ...fast,
      maxConsecutiveFailures: 2,
      archive: async () => ({ ok: false, error: "HTTP 429" }),
    });
    expect(failing.status).toBe("error");
    expect(failing.counts.failed).toBe(2);

    const controller = new AbortController();
    const onPostStatus = vi.fn();
    const stopped = await runProfileArchive({
      ...fakeGrid([[post("AAA"), post("BBB")]]),
      ...fast,
      signal: controller.signal,
      onPostStatus,
      archive: async () => {
        controller.abort();
        return { ok: false, error: "Session changed." };
      },
    });
    expect(stopped).toMatchObject({ status: "stopped", counts: { processed: 0 } });
    // The abort cut the archive short, so AAA goes back to waiting and BBB is never touched.
    expect(onPostStatus).toHaveBeenLastCalledWith(post("AAA"), "queued");
    expect(onPostStatus).not.toHaveBeenCalledWith(post("BBB"), "archiving");
  });
});

describe("store profile archive", () => {
  const counts = { processed: 1, total: 5, created: 1, existing: 0, failed: 0 };

  it("cancels the run when the user leaves the profile and keeps a summary on Stop", async () => {
    let signal: AbortSignal | undefined;
    let finish!: () => void;
    const archiveProfile = vi.fn((_username: string, context: { signal: AbortSignal; onProgress: (c: typeof counts) => void }) => {
      signal = context.signal;
      context.onProgress(counts);
      return new Promise<never>((_, reject) => {
        finish = () => reject(new Error("late"));
      });
    });
    const store = createInstagramArchiveStore({ inspectPostV2: vi.fn(), archiveProfile });
    store.syncAuthStatus({ authenticated: true, userId: 1 });
    store.setProfileUsername("alice");

    void store.startProfileArchive();
    expect(store.getSnapshot().profileState).toEqual({ status: "running", counts });

    store.stopProfileArchive();
    expect(signal?.aborted).toBe(true);
    expect(store.getSnapshot().profileState).toEqual({
      status: "finished",
      result: { status: "stopped", counts },
    });
    finish();
    await Promise.resolve();
    expect(store.getSnapshot().profileState.status).toBe("finished");

    void store.startProfileArchive();
    store.setProfileUsername(null);
    expect(signal?.aborted).toBe(true);
    expect(store.getSnapshot().profileState).toEqual({ status: "idle" });
  });
});
