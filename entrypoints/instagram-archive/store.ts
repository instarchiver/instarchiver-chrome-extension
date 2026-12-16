import type { AuthStatus } from "@/lib/auth/types";
import type { HoverPostTarget } from "@/lib/instagram/hover";
import type { InstagramPostMetadata } from "@/lib/instagram/metadata";
import type { ProfileArchiveCounts, ProfileArchiveResult } from "@/lib/instagram/profile";
import { parseInstagramStoryUrl } from "@/lib/instagram/url";
import type { ArchivePostErrorCode } from "@/lib/posts/types";

export type UrlV2State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "success"; metadata: InstagramPostMetadata }
  | { status: "error"; error: string };

export type V2InspectResult =
  | { ok: true; metadata: InstagramPostMetadata }
  | { ok: false; code?: ArchivePostErrorCode; retryAfterSeconds?: number; error: string };

export interface V2InspectContext {
  isStale: () => boolean;
}

export type ProfileArchiveState =
  | { status: "idle" }
  | { status: "running"; counts: ProfileArchiveCounts }
  | { status: "finished"; result: ProfileArchiveResult };

export interface ProfileArchiveContext {
  signal: AbortSignal;
  onProgress: (counts: ProfileArchiveCounts) => void;
}

export interface ArchiveOverlaySnapshot {
  currentUrl: string | null;
  v2State: UrlV2State;
  hoverTarget: HoverPostTarget | null;
  hoverV2State: UrlV2State;
  sessionExpiredNotice: string | null;
  profileUsername: string | null;
  profileState: ProfileArchiveState;
}

const EMPTY_COUNTS: ProfileArchiveCounts = {
  processed: 0,
  total: null,
  accepted: 0,
  failed: 0,
};

export const SESSION_EXPIRED_NOTICE_MS = 5_000;
export const STORY_AUTO_ARCHIVE_DELAY_MS = 350;
export const IDLESS_STORY_AUTO_ARCHIVE_DELAY_MS = 750;
const MAX_CONSECUTIVE_AUTO_STORY_FAILURES = 5;
const SESSION_EXPIRED_MESSAGE = "Session expired. Open Instarchiver to sign in again.";

export function createInstagramArchiveStore({
  inspectPostV2,
  archiveProfile,
  onVisibilityChange,
  initialPageVisible = true,
  initialAutoArchiveStories = true,
}: {
  inspectPostV2: (
    canonicalUrl: string,
    context: V2InspectContext
  ) => Promise<V2InspectResult>;
  archiveProfile: (
    username: string,
    context: ProfileArchiveContext
  ) => Promise<ProfileArchiveResult>;
  onVisibilityChange?: () => void;
  initialPageVisible?: boolean;
  initialAutoArchiveStories?: boolean;
}) {
  let currentUrl: string | null = null;
  let hoverTarget: HoverPostTarget | null = null;
  let isAuthenticated = false;
  let activeUserId: number | null = null;
  let authGeneration = 0;
  let pageVisible = initialPageVisible;
  let autoArchiveStoriesEnabled = initialAutoArchiveStories;
  let isDisposed = false;
  let v2ByUrl: Record<string, UrlV2State> = {};
  const inFlightV2Urls = new Map<string, number>();
  const autoAttemptedStoryUrls = new Set<string>();
  let storyAutoTimer: ReturnType<typeof setTimeout> | null = null;
  let autoArchivePaused = false;
  let autoArchivePausedUntil = 0;
  let autoArchivePauseEpoch = 0;
  let consecutiveAutoFailures = 0;
  let sessionExpiredNotice: string | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let profileUsername: string | null = null;
  let profileState: ProfileArchiveState = { status: "idle" };
  let profileController: AbortController | null = null;
  const listeners = new Set<() => void>();

  let cachedSnapshot: ArchiveOverlaySnapshot = {
    currentUrl: null,
    v2State: { status: "idle" },
    hoverTarget: null,
    hoverV2State: { status: "idle" },
    sessionExpiredNotice: null,
    profileUsername: null,
    profileState: { status: "idle" },
  };

  function rebuildSnapshot() {
    cachedSnapshot = {
      currentUrl,
      v2State: currentUrl ? (v2ByUrl[currentUrl] ?? { status: "idle" }) : { status: "idle" },
      hoverTarget,
      hoverV2State: hoverTarget
        ? (v2ByUrl[hoverTarget.url] ?? { status: "idle" })
        : { status: "idle" },
      sessionExpiredNotice,
      profileUsername,
      profileState,
    };
  }

  function notify() {
    rebuildSnapshot();
    for (const listener of listeners) {
      listener();
    }
  }

  function clearNoticeTimer() {
    if (noticeTimer !== null) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
  }

  function dismissSessionExpiredNotice() {
    clearNoticeTimer();
    if (sessionExpiredNotice !== null) {
      sessionExpiredNotice = null;
      notify();
      onVisibilityChange?.();
    }
  }

  function showSessionExpiredNotice(message: string) {
    clearNoticeTimer();
    sessionExpiredNotice = message;
    notify();
    onVisibilityChange?.();
    noticeTimer = setTimeout(() => {
      dismissSessionExpiredNotice();
    }, SESSION_EXPIRED_NOTICE_MS);
  }

  function isIdlessStoryUrl(url: string | null): boolean {
    return url !== null && parseInstagramStoryUrl(url)?.mediaId === null;
  }

  function dropIdlessStoryState(
    map: Record<string, UrlV2State>,
    url: string | null
  ): Record<string, UrlV2State> {
    if (url === null || !isIdlessStoryUrl(url) || !(url in map)) return map;
    const { [url]: _removed, ...rest } = map;
    return rest;
  }

  function cancelStoryAutoTimer() {
    if (storyAutoTimer !== null) {
      clearTimeout(storyAutoTimer);
      storyAutoTimer = null;
    }
  }

  function resetAutoArchiveGuards() {
    autoArchivePaused = false;
    autoArchivePausedUntil = 0;
    consecutiveAutoFailures = 0;
  }

  function scheduleStoryAutoArchive() {
    cancelStoryAutoTimer();
    if (isDisposed || !autoArchiveStoriesEnabled || !isAuthenticated || !pageVisible || !currentUrl) {
      return;
    }
    if (autoArchivePaused || Date.now() < autoArchivePausedUntil) return;

    const story = parseInstagramStoryUrl(currentUrl);
    if (!story) return;
    if (inFlightV2Urls.has(currentUrl) || autoAttemptedStoryUrls.has(currentUrl)) return;
    const existing = v2ByUrl[currentUrl];
    if (existing && existing.status !== "idle") return;

    const targetUrl = currentUrl;
    const targetGen = authGeneration;
    const delayMs =
      story.mediaId !== null ? STORY_AUTO_ARCHIVE_DELAY_MS : IDLESS_STORY_AUTO_ARCHIVE_DELAY_MS;

    storyAutoTimer = setTimeout(() => {
      storyAutoTimer = null;
      if (
        isDisposed ||
        !autoArchiveStoriesEnabled ||
        !isAuthenticated ||
        !pageVisible ||
        authGeneration !== targetGen ||
        currentUrl !== targetUrl
      ) {
        return;
      }
      if (autoArchivePaused || Date.now() < autoArchivePausedUntil) return;
      if (inFlightV2Urls.has(targetUrl) || autoAttemptedStoryUrls.has(targetUrl)) return;
      const state = v2ByUrl[targetUrl];
      if (state && state.status !== "idle") return;

      autoAttemptedStoryUrls.add(targetUrl);
      void runInspectUrlV2(targetUrl, true);
    }, delayMs);
  }

  function setAutoArchiveStories(enabled: boolean) {
    if (isDisposed || autoArchiveStoriesEnabled === enabled) return;
    autoArchiveStoriesEnabled = enabled;
    if (!enabled) {
      cancelStoryAutoTimer();
      return;
    }
    if (isAuthenticated && sessionExpiredNotice === null) {
      autoArchivePaused = false;
      consecutiveAutoFailures = 0;
    }
    scheduleStoryAutoArchive();
  }

  function setPageVisible(visible: boolean) {
    if (isDisposed || pageVisible === visible) return;
    pageVisible = visible;
    if (!visible) {
      cancelStoryAutoTimer();
    } else {
      scheduleStoryAutoArchive();
    }
  }

  function setCurrentUrl(nextUrl: string | null) {
    if (currentUrl === nextUrl) return;
    cancelStoryAutoTimer();
    if (isIdlessStoryUrl(currentUrl) && currentUrl !== null) {
      v2ByUrl = dropIdlessStoryState(v2ByUrl, currentUrl);
      autoAttemptedStoryUrls.delete(currentUrl);
    }
    if (nextUrl !== null && !inFlightV2Urls.has(nextUrl) && isIdlessStoryUrl(nextUrl)) {
      v2ByUrl = dropIdlessStoryState(v2ByUrl, nextUrl);
      autoAttemptedStoryUrls.delete(nextUrl);
    }
    currentUrl = nextUrl;
    notify();
    scheduleStoryAutoArchive();
  }

  function cancelProfileArchive() {
    profileController?.abort();
    profileController = null;
    profileState = { status: "idle" };
  }

  function setProfileUsername(nextUsername: string | null) {
    if (profileUsername === nextUsername) return;
    cancelProfileArchive();
    profileUsername = nextUsername;
    notify();
  }

  async function startProfileArchive() {
    if (!profileUsername || profileController) return;

    const controller = new AbortController();
    profileController = controller;
    let lastCounts = EMPTY_COUNTS;
    profileState = { status: "running", counts: lastCounts };
    notify();

    let result: ProfileArchiveResult;
    try {
      result = await archiveProfile(profileUsername, {
        signal: controller.signal,
        onProgress: (counts) => {
          if (profileController !== controller) return;
          lastCounts = counts;
          profileState = { status: "running", counts };
          notify();
        },
      });
    } catch {
      result = { status: "error", counts: lastCounts, error: "Unexpected error while archiving profile." };
    }

    // Stop, navigation, logout or dispose already reset the state.
    if (profileController !== controller) return;
    profileController = null;

    if (result.code === "SESSION_EXPIRED") {
      profileState = { status: "idle" };
      showSessionExpiredNotice(SESSION_EXPIRED_MESSAGE);
      return;
    }
    profileState = { status: "finished", result };
    notify();
  }

  function stopProfileArchive() {
    if (!profileController || profileState.status !== "running") return;
    const counts = profileState.counts;
    profileController.abort();
    profileController = null;
    profileState = { status: "finished", result: { status: "stopped", counts } };
    notify();
  }

  function dismissProfileResult() {
    if (profileState.status !== "finished") return;
    profileState = { status: "idle" };
    notify();
  }

  function setHoverTarget(nextTarget: HoverPostTarget | null) {
    if (
      hoverTarget?.url === nextTarget?.url &&
      hoverTarget?.top === nextTarget?.top &&
      hoverTarget?.left === nextTarget?.left
    ) {
      return;
    }
    const visibilityChanged = (hoverTarget === null) !== (nextTarget === null);
    hoverTarget = nextTarget;
    notify();
    if (visibilityChanged) {
      onVisibilityChange?.();
    }
  }

  function syncAuthStatus(status: AuthStatus) {
    const nextUserId = status.authenticated ? status.userId : null;
    const unchanged = status.authenticated === isAuthenticated && nextUserId === activeUserId;
    if (unchanged && !(status.authenticated && sessionExpiredNotice !== null)) {
      return;
    }

    if (!status.authenticated || nextUserId !== activeUserId) {
      cancelStoryAutoTimer();
      authGeneration += 1;
      v2ByUrl = {};
      inFlightV2Urls.clear();
      autoAttemptedStoryUrls.clear();
      autoArchivePauseEpoch += 1;
      resetAutoArchiveGuards();
      hoverTarget = null;
      cancelProfileArchive();
    }
    isAuthenticated = status.authenticated;
    activeUserId = nextUserId;
    if (status.authenticated && sessionExpiredNotice !== null) {
      clearNoticeTimer();
      sessionExpiredNotice = null;
    }
    notify();
    scheduleStoryAutoArchive();
  }

  function clearV2Error(url: string) {
    if (v2ByUrl[url]?.status === "error") {
      v2ByUrl = { ...v2ByUrl, [url]: { status: "idle" } };
      notify();
    }
  }

  function recordAutoFailure() {
    consecutiveAutoFailures += 1;
    if (consecutiveAutoFailures >= MAX_CONSECUTIVE_AUTO_STORY_FAILURES) {
      autoArchivePauseEpoch += 1;
      autoArchivePaused = true;
      cancelStoryAutoTimer();
    }
  }

  async function runInspectUrlV2(url: string, auto: boolean) {
    if (inFlightV2Urls.has(url)) return;

    if (url === currentUrl) {
      cancelStoryAutoTimer();
    }
    if (parseInstagramStoryUrl(url) !== null) {
      autoAttemptedStoryUrls.add(url);
    }

    const idlessStory = isIdlessStoryUrl(url);
    const requestUserId = activeUserId;
    const requestGen = authGeneration;
    const requestPauseEpoch = autoArchivePauseEpoch;
    inFlightV2Urls.set(url, requestGen);
    v2ByUrl = { ...v2ByUrl, [url]: { status: "loading" } };
    notify();

    try {
      const result = await inspectPostV2(url, { isStale: () => authGeneration !== requestGen });

      if (!result.ok && result.code === "SESSION_EXPIRED") {
        if (authGeneration === requestGen) {
          autoArchivePauseEpoch += 1;
          autoArchivePaused = true;
          cancelStoryAutoTimer();
        }
        if (
          activeUserId === requestUserId ||
          (requestUserId !== null && activeUserId === null)
        ) {
          v2ByUrl =
            idlessStory && currentUrl !== url
              ? dropIdlessStoryState(v2ByUrl, url)
              : { ...v2ByUrl, [url]: { status: "idle" } };
          showSessionExpiredNotice(SESSION_EXPIRED_MESSAGE);
        }
        return;
      }

      if (authGeneration !== requestGen || activeUserId !== requestUserId) {
        return;
      }

      if (result.ok) {
        if (!auto || requestPauseEpoch === autoArchivePauseEpoch) {
          resetAutoArchiveGuards();
        }
        if (idlessStory) {
          const resolvedStory = parseInstagramStoryUrl(result.metadata.url);
          if (resolvedStory?.mediaId) {
            autoAttemptedStoryUrls.add(resolvedStory.url);
            if (currentUrl === resolvedStory.url) {
              cancelStoryAutoTimer();
            }
            if (
              !inFlightV2Urls.has(resolvedStory.url) &&
              v2ByUrl[resolvedStory.url]?.status !== "success"
            ) {
              v2ByUrl = {
                ...v2ByUrl,
                [resolvedStory.url]: { status: "success", metadata: result.metadata },
              };
              if (currentUrl === resolvedStory.url) {
                notify();
              }
            }
          }
          if (currentUrl !== url) {
            return;
          }
        }
        v2ByUrl = {
          ...v2ByUrl,
          [url]: { status: "success", metadata: result.metadata },
        };
      } else {
        if (result.code === "RATE_LIMITED") {
          autoArchivePauseEpoch += 1;
          cancelStoryAutoTimer();
          if (result.retryAfterSeconds !== undefined && result.retryAfterSeconds > 0) {
            autoArchivePausedUntil = Math.max(
              autoArchivePausedUntil,
              Date.now() + result.retryAfterSeconds * 1000
            );
          } else {
            autoArchivePaused = true;
          }
        } else if (auto) {
          recordAutoFailure();
        }
        if (idlessStory && currentUrl !== url) {
          return;
        }
        v2ByUrl = {
          ...v2ByUrl,
          [url]: { status: "error", error: result.error },
        };
      }
      notify();
    } catch (error) {
      if (authGeneration !== requestGen || activeUserId !== requestUserId) return;
      if (auto) {
        recordAutoFailure();
      }
      if (idlessStory && currentUrl !== url) return;
      v2ByUrl = {
        ...v2ByUrl,
        [url]: {
          status: "error",
          error: error instanceof Error ? error.message : "Failed to inspect post metadata.",
        },
      };
      notify();
    } finally {
      if (inFlightV2Urls.get(url) === requestGen) {
        inFlightV2Urls.delete(url);
      }
    }
  }

  function inspectUrlV2(url: string) {
    return runInspectUrlV2(url, false);
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function getSnapshot(): ArchiveOverlaySnapshot {
    return cachedSnapshot;
  }

  function dispose() {
    isDisposed = true;
    authGeneration += 1;
    cancelStoryAutoTimer();
    clearNoticeTimer();
    cancelProfileArchive();
    listeners.clear();
  }

  return {
    subscribe,
    getSnapshot,
    setCurrentUrl,
    setPageVisible,
    setAutoArchiveStories,
    setHoverTarget,
    syncAuthStatus,
    clearV2Error,
    dismissSessionExpiredNotice,
    inspectUrlV2,
    setProfileUsername,
    startProfileArchive,
    stopProfileArchive,
    dismissProfileResult,
    dispose,
  };
}

export type InstagramArchiveStore = ReturnType<typeof createInstagramArchiveStore>;
