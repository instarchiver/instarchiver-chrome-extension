import { createRoot, type Root } from "react-dom/client";
import { browser } from "wxt/browser";
import { defineContentScript } from "wxt/utils/define-content-script";
import {
  createShadowRootUi,
  type ShadowRootContentScriptUi,
} from "wxt/utils/content-script-ui/shadow-root";
import { authStatusStorage } from "@/lib/auth/storage";
import type { AuthStatus } from "@/lib/auth/types";
import {
  clampHoverPosition,
  collectPostLinks,
  findMediaElement,
  resolveHoveredPost,
} from "@/lib/instagram/hover";
import {
  fetchInstagramPostMetadata,
  fetchInstagramStoryMetadata,
} from "@/lib/instagram/metadata";
import { runProfileArchive, type PostArchiveStatus } from "@/lib/instagram/profile";
import {
  extractInstagramProfileUsername,
  extractInstagramShortcode,
  normalizeInstagramPostUrl,
  parseInstagramStoryUrl,
} from "@/lib/instagram/url";
import type {
  ArchivePostResponse,
  PostArchiveMessage,
  StoryArchiveMessage,
} from "@/lib/posts/types";
import { normalizeAutoArchiveStories } from "@/lib/settings/auto-archive";
import { autoArchiveStoriesStorage } from "@/lib/settings/storage";
import { ArchiveOverlay } from "./instagram-archive/ArchiveOverlay";
import { applyPostBadge, clearPostBadges } from "./instagram-archive/post-badges";
import {
  createInstagramArchiveStore,
  type V2InspectResult,
} from "./instagram-archive/store";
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
    // A story page counts as the current "post" so it gets the same archive pill.
    const pageItemUrl = (rawUrl: string) =>
      normalizeInstagramPostUrl(rawUrl) ?? parseInstagramStoryUrl(rawUrl)?.url ?? null;
    let currentPostUrl: string | null = pageItemUrl(window.location.href);
    let currentProfileUsername: string | null = extractInstagramProfileUsername(
      window.location.href
    );
    let uiPromise: Promise<ShadowRootContentScriptUi<Root> | null> | null = null;
    let shadowHostRef: HTMLElement | null = null;
    let isMounted = false;
    let reconcileSeq = 0;

    let activeHoveredElement: Element | null = null;
    let activeAnchorElement: Element | null = null;
    let activeHoveredUrl: string | null = null;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    let positionRafId: number | null = null;
    // Per-post bulk archive status, keyed by shortcode like the runner's dedupe.
    const postStatuses = new Map<string, { status: PostArchiveStatus; error?: string }>();
    let badgeRafId: number | null = null;

    const store = createInstagramArchiveStore({
      inspectPostV2: (canonicalUrl, { isStale }) =>
        parseInstagramStoryUrl(canonicalUrl)
          ? archiveStoryUrl(canonicalUrl, isStale)
          : archivePostUrl(canonicalUrl, isStale),
      archiveProfile: (_username, { signal, onProgress }) => {
        resetPostBadges();
        return runProfileArchive({
          signal,
          onProgress,
          onPostStatus: (url, status, error) => {
            // The store goes idle on navigation or dismiss; late updates must not bring badges back.
            if (store.getSnapshot().profileState.status === "idle") return;
            postStatuses.set(postKey(url), { status, error });
            renderPostBadges();
          },
          collectPostUrls: () => collectProfilePostLinks().map((link) => link.url),
          scrollToBottom: () =>
            window.scrollTo({ top: document.documentElement.scrollHeight }),
          // Looked up again each time because Instagram re-renders grid tiles.
          focusPost: (url) =>
            collectProfilePostLinks()
              .find((link) => link.url === url)
              ?.element.scrollIntoView({ block: "center", behavior: "smooth" }),
          archive: (url) => archivePostUrl(url, () => signal.aborted),
        });
      },
      onVisibilityChange: () => {
        void reconcileUi();
      },
      initialPageVisible: document.visibilityState === "visible",
      initialAutoArchiveStories: false,
    });
    store.setCurrentUrl(currentPostUrl);
    store.setProfileUsername(currentProfileUsername);

    store.subscribe(() => {
      if (postStatuses.size > 0 && store.getSnapshot().profileState.status === "idle") {
        resetPostBadges();
      }
    });

    function postKey(url: string): string {
      return extractInstagramShortcode(url) ?? url;
    }

    function renderPostBadges() {
      if (postStatuses.size === 0) return;
      for (const { url, element } of collectProfilePostLinks()) {
        const entry = postStatuses.get(postKey(url));
        if (entry && element instanceof HTMLElement) {
          applyPostBadge(element, entry.status, entry.error);
        }
      }
    }

    // Instagram mounts new grid tiles while scrolling, so badges are applied again.
    function scheduleBadgeRender() {
      if (postStatuses.size === 0 || badgeRafId !== null) return;
      badgeRafId = requestAnimationFrame(() => {
        badgeRafId = null;
        renderPostBadges();
      });
    }

    function resetPostBadges() {
      postStatuses.clear();
      clearPostBadges();
    }

    function collectProfilePostLinks() {
      return collectPostLinks(document.querySelector("main") ?? document);
    }

    async function archivePostUrl(
      canonicalUrl: string,
      isStale: () => boolean
    ): Promise<V2InspectResult> {
      const result = await fetchInstagramPostMetadata(canonicalUrl, {
        origin: window.location.origin,
        currentPageUrl: window.location.href,
        cookie: document.cookie,
        doc: document,
      });
      if (!result.ok) {
        return { ok: false, error: result.error };
      }

      if (ctx.isInvalid || isStale()) {
        return { ok: false, error: "Session changed." };
      }

      const { raw: _instagramRaw, ...raw } = result.metadata;
      const response = await sendArchive({ type: "POST_ARCHIVE", url: canonicalUrl, raw });
      if (!response.ok) {
        return {
          ok: false,
          code: response.code,
          retryAfterSeconds: response.retryAfterSeconds,
          error: response.error,
        };
      }
      return { ok: true, metadata: result.metadata };
    }

    async function archiveStoryUrl(
      storyUrl: string,
      isStale: () => boolean
    ): Promise<V2InspectResult> {
      let visibleMediaUrls: string[] = [];
      if (parseInstagramStoryUrl(storyUrl)?.mediaId === null && document.body) {
        // The largest image or video on screen is the open story; its file name identifies it.
        const media = findMediaElement(document.body, 200, 200) as
          | HTMLImageElement
          | HTMLVideoElement
          | null;
        visibleMediaUrls = media
          ? [media.currentSrc, media instanceof HTMLVideoElement ? media.poster : ""]
          : [];
      }
      const result = await fetchInstagramStoryMetadata(
        storyUrl,
        { origin: window.location.origin, cookie: document.cookie, doc: document },
        visibleMediaUrls
      );
      if (!result.ok) {
        return {
          ok: false,
          ...(result.code ? { code: result.code } : {}),
          ...(result.retryAfterSeconds !== undefined
            ? { retryAfterSeconds: result.retryAfterSeconds }
            : {}),
          error: result.error,
        };
      }

      if (ctx.isInvalid || isStale()) {
        return { ok: false, error: "Session changed." };
      }

      const { raw: _instagramRaw, ...raw } = result.metadata;
      const response = await sendArchive({ type: "STORY_ARCHIVE", raw });
      if (!response.ok) {
        return {
          ok: false,
          code: response.code,
          retryAfterSeconds: response.retryAfterSeconds,
          error: response.error,
        };
      }
      return { ok: true, metadata: result.metadata };
    }

    async function sendArchive(
      message: PostArchiveMessage | StoryArchiveMessage
    ): Promise<ArchivePostResponse> {
      let response: ArchivePostResponse | undefined;
      try {
        response = (await browser.runtime.sendMessage(message)) as
          | ArchivePostResponse
          | undefined;
      } catch {
        return { ok: false, error: "Extension was reloaded. Refresh the page and try again." };
      }

      return (
        response ?? { ok: false, error: "Could not reach Instarchiver background service." }
      );
    }

    function shouldMount(): boolean {
      const snapshot = store.getSnapshot();
      return (
        snapshot.sessionExpiredNotice !== null ||
        (authStatus.authenticated &&
          (currentPostUrl !== null ||
            currentProfileUsername !== null ||
            snapshot.hoverTarget !== null))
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

      if (activeHoveredElement?.contains(target)) {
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
      const nextPostUrl = pageItemUrl(rawUrl);
      const nextProfileUsername = extractInstagramProfileUsername(rawUrl);
      if (nextPostUrl === currentPostUrl && nextProfileUsername === currentProfileUsername) return;
      currentPostUrl = nextPostUrl;
      currentProfileUsername = nextProfileUsername;
      clearHoverTarget();
      store.setCurrentUrl(nextPostUrl);
      store.setProfileUsername(nextProfileUsername);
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
    ctx.addEventListener(window, "scroll", scheduleBadgeRender, {
      capture: true,
      passive: true,
    });
    ctx.addEventListener(document.documentElement, "pointerleave", () => {
      if (activeHoveredElement) scheduleHideHover();
    });
    ctx.addEventListener(window, "blur", () => {
      if (activeHoveredElement) scheduleHideHover();
    });

    ctx.addEventListener(document, "visibilitychange", () => {
      store.setPageVisible(document.visibilityState === "visible");
    });

    let autoArchiveSettingHydrated = false;
    const unwatchAutoArchive = autoArchiveStoriesStorage.watch((nextEnabled) => {
      autoArchiveSettingHydrated = true;
      store.setAutoArchiveStories(normalizeAutoArchiveStories(nextEnabled));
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
      unwatchAutoArchive();
      cancelHideTimer();
      if (positionRafId !== null) {
        cancelAnimationFrame(positionRafId);
        positionRafId = null;
      }
      if (badgeRafId !== null) {
        cancelAnimationFrame(badgeRafId);
        badgeRafId = null;
      }
      resetPostBadges();
      store.dispose();
      shadowHostRef = null;
      isMounted = false;
    });

    const [storedAuthStatus, storedAutoArchive] = await Promise.all([
      authStatusStorage.getValue(),
      autoArchiveStoriesStorage.getValue().catch(() => true),
    ]);
    authStatus = storedAuthStatus;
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
    if (!autoArchiveSettingHydrated) {
      store.setAutoArchiveStories(normalizeAutoArchiveStories(storedAutoArchive));
    }
    store.syncAuthStatus(authStatus);
    await reconcileUi();
  },
});
