import type { ArchivePostErrorCode } from "../posts/types";
import { extractInstagramShortcode } from "./url";

export interface ProfileArchiveCounts {
  processed: number;
  total: number | null;
  created: number;
  existing: number;
  failed: number;
}

export type ProfileArchiveItemResult =
  | { ok: true; created?: boolean }
  | { ok: false; code?: ArchivePostErrorCode; error: string };

export type PostArchiveStatus = "queued" | "archiving" | "created" | "existing" | "failed";

export interface ProfileArchiveResult {
  status: "done" | "stopped" | "error";
  counts: ProfileArchiveCounts;
  code?: ArchivePostErrorCode;
  error?: string;
}

export interface RunProfileArchiveDeps {
  /** Canonical post URLs currently in the profile grid. */
  collectPostUrls: () => string[];
  /** Scrolls the page so Instagram loads the next rows of the grid. */
  scrollToBottom: () => void;
  /** Brings the post about to be archived into view. */
  focusPost?: (url: string) => void;
  /** Fetches the post's details and archives it. */
  archive: (url: string) => Promise<ProfileArchiveItemResult>;
  onProgress?: (counts: ProfileArchiveCounts) => void;
  onPostStatus?: (url: string, status: PostArchiveStatus, error?: string) => void;
  signal?: AbortSignal;
  scrollDelayMs?: number;
  postDelayMs?: number;
  maxIdleScrolls?: number;
  maxConsecutiveFailures?: number;
}

const DEFAULT_SCROLL_DELAY_MS = 1_500;
const DEFAULT_POST_DELAY_MS = 1_000;
const DEFAULT_MAX_IDLE_SCROLLS = 3;
const DEFAULT_MAX_CONSECUTIVE_FAILURES = 5;

function statusOf(result: ProfileArchiveItemResult): "created" | "existing" | "failed" {
  if (!result.ok) return "failed";
  return result.created ? "created" : "existing";
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

export async function runProfileArchive(deps: RunProfileArchiveDeps): Promise<ProfileArchiveResult> {
  const scrollDelayMs = deps.scrollDelayMs ?? DEFAULT_SCROLL_DELAY_MS;
  const postDelayMs = deps.postDelayMs ?? DEFAULT_POST_DELAY_MS;
  const maxIdleScrolls = deps.maxIdleScrolls ?? DEFAULT_MAX_IDLE_SCROLLS;
  const maxFailures = deps.maxConsecutiveFailures ?? DEFAULT_MAX_CONSECUTIVE_FAILURES;
  const counts: ProfileArchiveCounts = {
    processed: 0,
    total: null,
    created: 0,
    existing: 0,
    failed: 0,
  };
  const aborted = () => deps.signal?.aborted === true;
  const finish = (
    status: ProfileArchiveResult["status"],
    extra: Pick<ProfileArchiveResult, "code" | "error"> = {}
  ): ProfileArchiveResult => ({ status, counts: { ...counts }, ...extra });

  // Keyed by shortcode: the grid links /{username}/p/{code}/ and /p/{code}/ to the same post.
  const seen = new Set<string>();
  let idleScrolls = 0;
  let consecutiveFailures = 0;

  for (;;) {
    if (aborted()) return finish("stopped");

    const fresh = deps.collectPostUrls().filter((url) => {
      const key = extractInstagramShortcode(url) ?? url;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    for (const url of fresh) deps.onPostStatus?.(url, "queued");

    for (const url of fresh) {
      if (aborted()) return finish("stopped");

      deps.focusPost?.(url);
      deps.onPostStatus?.(url, "archiving");
      let result: ProfileArchiveItemResult;
      try {
        result = await deps.archive(url);
      } catch {
        result = { ok: false, error: "Unexpected error while archiving post." };
      }
      if (aborted()) {
        // A failure here is usually the abort itself, so the post counts as not archived yet.
        deps.onPostStatus?.(url, result.ok ? statusOf(result) : "queued");
        return finish("stopped");
      }
      const status = statusOf(result);
      deps.onPostStatus?.(url, status, result.ok ? undefined : result.error);

      counts.processed += 1;
      counts[status] += 1;
      consecutiveFailures = result.ok ? 0 : consecutiveFailures + 1;
      deps.onProgress?.({ ...counts });

      if (!result.ok && (result.code === "SESSION_EXPIRED" || result.code === "RATE_LIMITED")) {
        return finish("error", { code: result.code, error: result.error });
      }
      if (consecutiveFailures >= maxFailures) {
        return finish("error", {
          error: `Stopped after ${maxFailures} failed posts in a row. Instagram may be limiting requests, so try again later.`,
        });
      }

      await sleep(postDelayMs);
    }

    idleScrolls = fresh.length === 0 ? idleScrolls + 1 : 0;
    if (idleScrolls >= maxIdleScrolls) return finish("done");

    deps.scrollToBottom();
    await sleep(scrollDelayMs);
  }
}
