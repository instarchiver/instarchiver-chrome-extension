import { createRoot, type Root } from "react-dom/client";
import { browser } from "wxt/browser";
import { defineContentScript } from "wxt/utils/define-content-script";
import {
  createShadowRootUi,
  type ShadowRootContentScriptUi,
} from "wxt/utils/content-script-ui/shadow-root";
import { authStatusStorage } from "@/lib/auth/storage";
import type { AuthStatus } from "@/lib/auth/types";
import { clampHoverPosition, resolveHoveredPost } from "@/lib/instagram/hover";
import {
  fetchInstagramPostMetadata,
  logInstagramArchiveV2Result,
  logInstagramMetadataFailure,
  logInstagramPostMetadata,
} from "@/lib/instagram/metadata";
import { normalizeInstagramPostUrl } from "@/lib/instagram/url";
import type { ArchivePostResponse } from "@/lib/posts/types";
import { ArchiveOverlay } from "./instagram-archive/ArchiveOverlay";
import { createInstagramArchiveStore } from "./instagram-archive/store";
import "./instagram-archive/style.css";

interface NavigationLike {
  addEventListener(type: "currententrychange", listener: () => void): void;
  removeEventListener(type: "currententrychange", listener: () => void): void;
}

const HOVER_HIDE_DELAY_MS = 180;

export default defineContentScript({
  matches: [
    "https://www.instagram.com/*",
    "https://instagram.com/*",
    "https://m.instagram.com/*",
  ],
  cssInjectionMode: "ui",
  runAt: "document_idle",
  async main(ctx) {
    let authStatus: AuthStatus = { authenticated: false, userId: null };
    let currentPostUrl: string | null = normalizeInstagramPostUrl(window.location.href);
    let uiPromise: Promise<ShadowRootContentScriptUi<Root> | null> | null = null;
    let shadowHostRef: HTMLElement | null = null;
    let isMounted = false;
    let reconcileSeq = 0;

    let activeHoveredElement: Element | null = null;
    let activeAnchorElement: Element | null = null;
    let activeHoveredUrl: string | null = null;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    let positionRafId: number | null = null;

    const store = createInstagramArchiveStore({
      sendArchiveMessage: (canonicalUrl) =>
        browser.runtime.sendMessage({
          type: "POST_ARCHIVE",
          url: canonicalUrl,
        }) as Promise<ArchivePostResponse | undefined>,
      inspectPostV2: async (canonicalUrl, { isStale }) => {
        const result = await fetchInstagramPostMetadata(canonicalUrl, {
          origin: window.location.origin,
          currentPageUrl: window.location.href,
          cookie: document.cookie,
          doc: document,
        });
        if (!result.ok) {
          logInstagramMetadataFailure(canonicalUrl, result.error, result.attempts);
          return { ok: false, error: result.error };
        }

        logInstagramPostMetadata(result.metadata);

        if (ctx.isInvalid || isStale()) {
          return { ok: false, error: "Session changed." };
        }

        const { raw: _instagramRaw, ...rawPayload } = result.metadata;
        let response: ArchivePostResponse | undefined;
        try {
          response = (await browser.runtime.sendMessage({
            type: "POST_ARCHIVE",
            url: canonicalUrl,
            raw: rawPayload,
          })) as ArchivePostResponse | undefined;
        } catch {
          const reloadError: ArchivePostResponse = {
            ok: false,
            error: "Extension was reloaded. Refresh the page and try again.",
          };
          logInstagramArchiveV2Result(canonicalUrl, reloadError);
          return { ok: false, error: reloadError.error };
        }

        logInstagramArchiveV2Result(canonicalUrl, response);

        if (!response) {
          return {
            ok: false,
            error: "Could not reach Instarchiver background service.",
          };
        }
        if (!response.ok) {
          return { ok: false, code: response.code, error: response.error };
        }
        return {
          ok: true,
          metadata: result.metadata,
          created: response.created,
          post: response.post,
        };
      },
      onVisibilityChange: () => {
        void reconcileUi();
      },
    });
    store.setCurrentUrl(currentPostUrl);

    function shouldMount(): boolean {
      const snapshot = store.getSnapshot();
      return (
        snapshot.sessionExpiredNotice !== null ||
        (authStatus.authenticated && (currentPostUrl !== null || snapshot.hoverTarget !== null))
      );
    }

    function ensureUi(): Promise<ShadowRootContentScriptUi<Root> | null> {
      if (uiPromise) return uiPromise;

      uiPromise = createShadowRootUi<Root>(ctx, {
        name: "instarchiver-post-action",
        position: "inline",
        anchor: "body",
        isolateEvents: [
          "keydown",
          "keyup",
          "keypress",
          "mousedown",
          "mouseup",
          "pointerdown",
          "pointerup",
          "click",
        ],
        onMount: (uiContainer) => {
          const mountNode = document.createElement("div");
          uiContainer.append(mountNode);
          const root = createRoot(mountNode);
          root.render(<ArchiveOverlay store={store} />);
          return root;
        },
        onRemove: (root) => {
          root?.unmount();
        },
      })
        .then((ui) => {
          shadowHostRef = ui.shadowHost;
          return ui;
        })
        .catch((error) => {
          console.warn("[instarchiver] Failed to mount archive UI", error);
          uiPromise = null;
          return null;
        });

      return uiPromise;
    }

    async function reconcileUi() {
      const seq = ++reconcileSeq;
      if (ctx.isInvalid) return;

      if (!shouldMount()) {
        if (isMounted && uiPromise) {
          const ui = await uiPromise;
          if (!ctx.isInvalid && seq === reconcileSeq && !shouldMount() && isMounted && ui) {
            ui.remove();
            isMounted = false;
          }
        }
        return;
      }

      const ui = await ensureUi();
      if (!ui || ctx.isInvalid || seq !== reconcileSeq || !shouldMount()) {
        return;
      }

      if (!isMounted) {
        ui.mount();
        isMounted = true;
      }
    }

    function cancelHideTimer() {
      if (hideTimer !== null) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
    }

    function clearHoverTarget() {
      cancelHideTimer();
      activeHoveredElement = null;
      activeAnchorElement = null;
      activeHoveredUrl = null;
      store.setHoverTarget(null);
    }

    function scheduleHideHover() {
      cancelHideTimer();
      hideTimer = setTimeout(() => {
        hideTimer = null;
        clearHoverTarget();
      }, HOVER_HIDE_DELAY_MS);
    }

    function updateActiveHoverPosition() {
      if (!authStatus.authenticated || !activeAnchorElement || !activeHoveredUrl) {
        return;
      }
      if (!activeAnchorElement.isConnected) {
        clearHoverTarget();
        return;
      }
      const pos = clampHoverPosition(activeAnchorElement.getBoundingClientRect(), {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      if (!pos || activeHoveredUrl === currentPostUrl) {
        clearHoverTarget();
        return;
      }
      store.setHoverTarget({ url: activeHoveredUrl, ...pos });
    }

    function handlePointerOver(event: Event) {
      if (!authStatus.authenticated || ctx.isInvalid) return;
      const target = event.target;
      if (!(target instanceof Element)) return;

      if (shadowHostRef && (target === shadowHostRef || shadowHostRef.contains(target))) {
        cancelHideTimer();
        return;
      }

      if (activeHoveredElement && activeHoveredElement.contains(target)) {
        cancelHideTimer();
        return;
      }

      const resolved = resolveHoveredPost(target);
      if (!resolved || resolved.url === currentPostUrl) {
        if (activeHoveredElement) {
          scheduleHideHover();
        }
        return;
      }

      const pos = clampHoverPosition(resolved.anchorElement.getBoundingClientRect(), {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      if (!pos) {
        if (activeHoveredElement) {
          scheduleHideHover();
        }
        return;
      }

      cancelHideTimer();
      activeHoveredElement = resolved.element;
      activeAnchorElement = resolved.anchorElement;
      activeHoveredUrl = resolved.url;
      store.setHoverTarget({ url: resolved.url, ...pos });
    }

    function handleViewportChange() {
      if (!activeAnchorElement || positionRafId !== null) return;
      positionRafId = requestAnimationFrame(() => {
        positionRafId = null;
        updateActiveHoverPosition();
      });
    }

    function handleUrlChange(rawUrl: string) {
      const nextPostUrl = normalizeInstagramPostUrl(rawUrl);
      if (nextPostUrl === currentPostUrl) return;
      currentPostUrl = nextPostUrl;
      clearHoverTarget();
      store.setCurrentUrl(nextPostUrl);
      void reconcileUi();
    }

    const nav = (window as Window & { navigation?: NavigationLike }).navigation;
    if (nav) {
      const onCurrentEntryChange = () => {
        handleUrlChange(window.location.href);
      };
      nav.addEventListener("currententrychange", onCurrentEntryChange);
      ctx.onInvalidated(() => {
        nav.removeEventListener("currententrychange", onCurrentEntryChange);
      });
    }

    // Fallback for browsers or navigations not captured by currententrychange.
    ctx.addEventListener(window, "wxt:locationchange", (event) => {
      handleUrlChange(event.newUrl.href);
    });

    ctx.addEventListener(document, "pointerover", handlePointerOver, { passive: true });
    ctx.addEventListener(window, "scroll", handleViewportChange, {
      capture: true,
      passive: true,
    });
    ctx.addEventListener(window, "resize", handleViewportChange, { passive: true });
    ctx.addEventListener(document.documentElement, "pointerleave", () => {
      if (activeHoveredElement) scheduleHideHover();
    });
    ctx.addEventListener(window, "blur", () => {
      if (activeHoveredElement) scheduleHideHover();
    });

    const unwatch = authStatusStorage.watch((nextStatus) => {
      const resolved = nextStatus ?? { authenticated: false, userId: null };
      const changed =
        resolved.authenticated !== authStatus.authenticated ||
        resolved.userId !== authStatus.userId;
      if (!changed) return;
      authStatus = resolved;
      if (!resolved.authenticated) {
        clearHoverTarget();
      }
      store.syncAuthStatus(resolved);
      void reconcileUi();
    });

    ctx.onInvalidated(() => {
      unwatch();
      cancelHideTimer();
      if (positionRafId !== null) {
        cancelAnimationFrame(positionRafId);
        positionRafId = null;
      }
      store.dispose();
      shadowHostRef = null;
      isMounted = false;
    });

    authStatus = await authStatusStorage.getValue();
    if (!authStatus.authenticated && !ctx.isInvalid) {
      try {
        const synced = (await browser.runtime.sendMessage({
          type: "AUTH_GET_STATUS",
        })) as AuthStatus | undefined;
        if (synced?.authenticated) {
          authStatus = synced;
        }
      } catch {
        // Ignore if background worker is unavailable during reload.
      }
    }
    if (ctx.isInvalid) return;
    store.syncAuthStatus(authStatus);
    await reconcileUi();
  },
});
