import type { AuthStatus } from "@/lib/auth/types";
import type { HoverPostTarget } from "@/lib/instagram/hover";
import type { InstagramPostMetadata } from "@/lib/instagram/metadata";
import type {
  ArchivedPostSummary,
  ArchivePostErrorCode,
  ArchivePostResponse,
} from "@/lib/posts/types";

export type UrlArchiveState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "success"; created: boolean; post: ArchivedPostSummary }
  | { status: "error"; error: string };

export type UrlV2State =
  | { status: "idle" }
  | { status: "loading" }
  | {
      status: "success";
      metadata: InstagramPostMetadata;
      created?: boolean;
      post?: ArchivedPostSummary;
    }
  | { status: "error"; error: string };

export type V2InspectResult =
  | {
      ok: true;
      metadata: InstagramPostMetadata;
      created?: boolean;
      post?: ArchivedPostSummary;
    }
  | { ok: false; code?: ArchivePostErrorCode; error: string };

export interface V2InspectContext {
  isStale: () => boolean;
}

export interface ArchiveOverlaySnapshot {
  currentUrl: string | null;
  urlState: UrlArchiveState;
  v2State: UrlV2State;
  hoverTarget: HoverPostTarget | null;
  hoverUrlState: UrlArchiveState;
  hoverV2State: UrlV2State;
  sessionExpiredNotice: string | null;
}

export const SESSION_EXPIRED_NOTICE_MS = 5_000;

export function createInstagramArchiveStore({
  sendArchiveMessage,
  inspectPostV2,
  onVisibilityChange,
}: {
  sendArchiveMessage: (canonicalUrl: string) => Promise<ArchivePostResponse | undefined>;
  inspectPostV2?: (
    canonicalUrl: string,
    context: V2InspectContext
  ) => Promise<V2InspectResult>;
  onVisibilityChange?: () => void;
}) {
  let currentUrl: string | null = null;
  let hoverTarget: HoverPostTarget | null = null;
  let activeUserId: number | null = null;
  let authGeneration = 0;
  let byUrl: Record<string, UrlArchiveState> = {};
  let v2ByUrl: Record<string, UrlV2State> = {};
  const inFlightUrls = new Set<string>();
  const inFlightV2Urls = new Map<string, number>();
  let sessionExpiredNotice: string | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();

  let cachedSnapshot: ArchiveOverlaySnapshot = {
    currentUrl: null,
    urlState: { status: "idle" },
    v2State: { status: "idle" },
    hoverTarget: null,
    hoverUrlState: { status: "idle" },
    hoverV2State: { status: "idle" },
    sessionExpiredNotice: null,
  };

  function rebuildSnapshot() {
    cachedSnapshot = {
      currentUrl,
      urlState: currentUrl ? (byUrl[currentUrl] ?? { status: "idle" }) : { status: "idle" },
      v2State: currentUrl ? (v2ByUrl[currentUrl] ?? { status: "idle" }) : { status: "idle" },
      hoverTarget,
      hoverUrlState: hoverTarget
        ? (byUrl[hoverTarget.url] ?? { status: "idle" })
        : { status: "idle" },
      hoverV2State: hoverTarget
        ? (v2ByUrl[hoverTarget.url] ?? { status: "idle" })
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
      authGeneration += 1;
      byUrl = {};
      v2ByUrl = {};
      inFlightUrls.clear();
      inFlightV2Urls.clear();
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

  function clearV2Error(url: string) {
    if (v2ByUrl[url]?.status === "error") {
      v2ByUrl = { ...v2ByUrl, [url]: { status: "idle" } };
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

  async function inspectUrlV2(url: string) {
    if (inFlightV2Urls.has(url)) return;

    const requestUserId = activeUserId;
    const requestGen = authGeneration;
    inFlightV2Urls.set(url, requestGen);
    v2ByUrl = { ...v2ByUrl, [url]: { status: "loading" } };
    notify();

    try {
      const result = inspectPostV2
        ? await inspectPostV2(url, { isStale: () => authGeneration !== requestGen })
        : ({ ok: false, error: "Metadata inspector is unavailable." } satisfies V2InspectResult);

      if (!result.ok && result.code === "SESSION_EXPIRED") {
        if (
          activeUserId === requestUserId ||
          (requestUserId !== null && activeUserId === null)
        ) {
          v2ByUrl = { ...v2ByUrl, [url]: { status: "idle" } };
          showSessionExpiredNotice("Session expired. Open Instarchiver to sign in again.");
        }
        return;
      }

      if (authGeneration !== requestGen || activeUserId !== requestUserId) {
        return;
      }

      if (result.ok) {
        v2ByUrl = {
          ...v2ByUrl,
          [url]: {
            status: "success",
            metadata: result.metadata,
            ...(result.created !== undefined ? { created: result.created } : {}),
            ...(result.post !== undefined ? { post: result.post } : {}),
          },
        };
      } else {
        v2ByUrl = {
          ...v2ByUrl,
          [url]: { status: "error", error: result.error },
        };
      }
      notify();
    } catch (error) {
      if (authGeneration !== requestGen || activeUserId !== requestUserId) return;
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
    authGeneration += 1;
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
    clearV2Error,
    dismissSessionExpiredNotice,
    archiveUrl,
    inspectUrlV2,
    dispose,
  };
}

export type InstagramArchiveStore = ReturnType<typeof createInstagramArchiveStore>;
