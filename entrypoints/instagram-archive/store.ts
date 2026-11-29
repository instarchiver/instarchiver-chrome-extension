import type { AuthStatus } from "@/lib/auth/types";
import type { HoverPostTarget } from "@/lib/instagram/hover";
import type { ArchivedPostSummary, ArchivePostResponse } from "@/lib/posts/types";

export type UrlArchiveState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "success"; created: boolean; post: ArchivedPostSummary }
  | { status: "error"; error: string };

export interface ArchiveOverlaySnapshot {
  currentUrl: string | null;
  urlState: UrlArchiveState;
  hoverTarget: HoverPostTarget | null;
  hoverUrlState: UrlArchiveState;
  sessionExpiredNotice: string | null;
}

export const SESSION_EXPIRED_NOTICE_MS = 5_000;

export function createInstagramArchiveStore({
  sendArchiveMessage,
  onVisibilityChange,
}: {
  sendArchiveMessage: (canonicalUrl: string) => Promise<ArchivePostResponse | undefined>;
  onVisibilityChange?: () => void;
}) {
  let currentUrl: string | null = null;
  let hoverTarget: HoverPostTarget | null = null;
  let activeUserId: number | null = null;
  let byUrl: Record<string, UrlArchiveState> = {};
  const inFlightUrls = new Set<string>();
  let sessionExpiredNotice: string | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();

  let cachedSnapshot: ArchiveOverlaySnapshot = {
    currentUrl: null,
    urlState: { status: "idle" },
    hoverTarget: null,
    hoverUrlState: { status: "idle" },
    sessionExpiredNotice: null,
  };

  function rebuildSnapshot() {
    cachedSnapshot = {
      currentUrl,
      urlState: currentUrl ? (byUrl[currentUrl] ?? { status: "idle" }) : { status: "idle" },
      hoverTarget,
      hoverUrlState: hoverTarget
        ? (byUrl[hoverTarget.url] ?? { status: "idle" })
        : { status: "idle" },
      sessionExpiredNotice,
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

  function setCurrentUrl(nextUrl: string | null) {
    if (currentUrl === nextUrl) return;
    currentUrl = nextUrl;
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
    if (!status.authenticated || status.userId !== activeUserId) {
      byUrl = {};
      inFlightUrls.clear();
      hoverTarget = null;
    }
    activeUserId = status.authenticated ? status.userId : null;
    if (status.authenticated && sessionExpiredNotice !== null) {
      clearNoticeTimer();
      sessionExpiredNotice = null;
    }
    notify();
  }

  function clearUrlError(url: string) {
    if (byUrl[url]?.status === "error") {
      byUrl = { ...byUrl, [url]: { status: "idle" } };
      notify();
    }
  }

  async function archiveUrl(url: string) {
    if (inFlightUrls.has(url)) return;

    const requestUserId = activeUserId;
    inFlightUrls.add(url);
    byUrl = { ...byUrl, [url]: { status: "loading" } };
    notify();

    try {
      const response = await sendArchiveMessage(url);
      // Ignore stale responses if the user logged out or switched accounts mid-request.
      if (activeUserId !== requestUserId) {
        return;
      }

      if (!response) {
        byUrl = {
          ...byUrl,
          [url]: { status: "error", error: "Could not reach Instarchiver background service." },
        };
        notify();
        return;
      }

      if (response.ok) {
        byUrl = {
          ...byUrl,
          [url]: { status: "success", created: response.created, post: response.post },
        };
        notify();
        return;
      }

      if (response.code === "SESSION_EXPIRED") {
        byUrl = { ...byUrl, [url]: { status: "idle" } };
        showSessionExpiredNotice("Session expired. Open Instarchiver to sign in again.");
        return;
      }

      byUrl = {
        ...byUrl,
        [url]: { status: "error", error: response.error },
      };
      notify();
    } catch {
      if (activeUserId !== requestUserId) return;
      byUrl = {
        ...byUrl,
        [url]: {
          status: "error",
          error: "Extension was reloaded. Refresh the page and try again.",
        },
      };
      notify();
    } finally {
      inFlightUrls.delete(url);
    }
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
    clearNoticeTimer();
    listeners.clear();
  }

  return {
    subscribe,
    getSnapshot,
    setCurrentUrl,
    setHoverTarget,
    syncAuthStatus,
    clearUrlError,
    dismissSessionExpiredNotice,
    archiveUrl,
    dispose,
  };
}

export type InstagramArchiveStore = ReturnType<typeof createInstagramArchiveStore>;
