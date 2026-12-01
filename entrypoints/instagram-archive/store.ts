import type { AuthStatus } from "@/lib/auth/types";
import type { HoverPostTarget } from "@/lib/instagram/hover";
import type { InstagramPostMetadata } from "@/lib/instagram/metadata";
import type { ArchivedPostSummary, ArchivePostErrorCode } from "@/lib/posts/types";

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
  v2State: UrlV2State;
  hoverTarget: HoverPostTarget | null;
  hoverV2State: UrlV2State;
  sessionExpiredNotice: string | null;
}

export const SESSION_EXPIRED_NOTICE_MS = 5_000;

export function createInstagramArchiveStore({
  inspectPostV2,
  onVisibilityChange,
}: {
  inspectPostV2: (
    canonicalUrl: string,
    context: V2InspectContext
  ) => Promise<V2InspectResult>;
  onVisibilityChange?: () => void;
}) {
  let currentUrl: string | null = null;
  let hoverTarget: HoverPostTarget | null = null;
  let activeUserId: number | null = null;
  let authGeneration = 0;
  let v2ByUrl: Record<string, UrlV2State> = {};
  const inFlightV2Urls = new Map<string, number>();
  let sessionExpiredNotice: string | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();

  let cachedSnapshot: ArchiveOverlaySnapshot = {
    currentUrl: null,
    v2State: { status: "idle" },
    hoverTarget: null,
    hoverV2State: { status: "idle" },
    sessionExpiredNotice: null,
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
      v2ByUrl = {};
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

  function clearV2Error(url: string) {
    if (v2ByUrl[url]?.status === "error") {
      v2ByUrl = { ...v2ByUrl, [url]: { status: "idle" } };
      notify();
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
      const result = await inspectPostV2(url, { isStale: () => authGeneration !== requestGen });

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
    clearV2Error,
    dismissSessionExpiredNotice,
    inspectUrlV2,
    dispose,
  };
}

export type InstagramArchiveStore = ReturnType<typeof createInstagramArchiveStore>;
