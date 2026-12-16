import { normalizeInstagramPostUrl } from "./url";

export interface RectLike {
  top: number;
  right: number;
  bottom: number;
  left: number;
  width: number;
  height: number;
}

export interface HoverPosition {
  top: number;
  left: number;
}

export interface HoverPostTarget extends HoverPosition {
  url: string;
}

const MIN_POST_TILE_SIZE = 100;
const MIN_ARTICLE_MEDIA_WIDTH = 180;
const MIN_ARTICLE_MEDIA_HEIGHT = 120;
const MIN_FALLBACK_MEDIA_WIDTH = 160;
const MIN_FALLBACK_MEDIA_HEIGHT = 120;
const MAX_ANCESTOR_WALK_DEPTH = 8;
const MAX_CARD_WIDTH = 950;
const VIEWPORT_PADDING = 12;
const HOVER_INSET = 10;
const PILL_HEIGHT_GUARD = 52;
const MIN_ANCHORED_RIGHT = 160;
const MIN_STORY_MEDIA_WIDTH = 200;
const MIN_STORY_MEDIA_HEIGHT = 120;
const MIN_STORY_OVERLAP_MEDIA_SIZE = 100;
const STORY_CENTER_BAND_RATIO = 0.25;
const STORY_AREA_TIE_RATIO = 0.05;
const STORY_OVERLAP_MIN_RATIO = 0.5;
const STORY_TIME_X_PAD = 24;
const STORY_TIME_BOTTOM_PAD = 40;

export interface StoryScreenHints {
  mediaUrls: string[];
  takenAtTimestamps: number[];
}

interface MediaLikeElement extends Element {
  src?: string;
  currentSrc?: string;
  poster?: string;
  srcset?: string;
}

interface AnchorLikeElement extends Element {
  href?: string;
  getAttribute(name: string): string | null;
  querySelector(selectors: string): Element | null;
}

function resolveAnchorUrl(anchor: AnchorLikeElement): string | null {
  const raw = anchor.href || anchor.getAttribute("href");
  if (!raw) return null;
  try {
    const absolute = new URL(raw, "https://www.instagram.com").toString();
    return normalizeInstagramPostUrl(absolute);
  } catch {
    return null;
  }
}

export function collectPostLinks(
  root: Pick<ParentNode, "querySelectorAll">
): Array<{ url: string; element: Element }> {
  const links: Array<{ url: string; element: Element }> = [];
  for (const anchor of Array.from(root.querySelectorAll("a[href]"))) {
    const url = resolveAnchorUrl(anchor as AnchorLikeElement);
    if (url) links.push({ url, element: anchor });
  }
  return links;
}

export function findMediaElement(
  root: Element,
  minWidth: number,
  minHeight: number
): Element | null {
  const candidates = root.querySelectorAll?.("video, img") ?? [];
  let best: Element | null = null;
  let bestArea = 0;

  for (const candidate of candidates) {
    const rect = candidate.getBoundingClientRect();
    if (rect.width < minWidth || rect.height < minHeight) {
      continue;
    }
    const area = rect.width * rect.height;
    if (area > bestArea) {
      best = candidate;
      bestArea = area;
    }
  }

  return best;
}

export function findArticlePermalinkUrl(article: Element): string | null {
  const anchors = article.querySelectorAll("a[href]");
  let fallback: string | null = null;

  for (const node of anchors) {
    const anchor = node as AnchorLikeElement;
    const url = resolveAnchorUrl(anchor);
    if (!url) continue;
    if (anchor.querySelector("time")) {
      return url;
    }
    if (fallback === null) {
      fallback = url;
    }
  }

  return fallback;
}

export function findArticleAnchorElement(article: Element): Element {
  return (
    findMediaElement(article, MIN_ARTICLE_MEDIA_WIDTH, MIN_ARTICLE_MEDIA_HEIGHT) ??
    article
  );
}

function findUniqueContainerPostUrl(container: Element): string | null {
  const anchors = container.querySelectorAll("a[href]");
  const uniqueUrls = new Set<string>();

  for (const node of anchors) {
    const anchor = node as AnchorLikeElement;
    const url = resolveAnchorUrl(anchor);
    if (!url) continue;
    if (anchor.querySelector("time")) {
      return url;
    }
    uniqueUrls.add(url);
    if (uniqueUrls.size > 1) {
      return null;
    }
  }

  return uniqueUrls.size === 1 ? uniqueUrls.values().next().value ?? null : null;
}

export function clampHoverPosition(
  rect: RectLike,
  viewport: { width: number; height: number }
): HoverPosition | null {
  if (rect.width < MIN_POST_TILE_SIZE || rect.height < MIN_POST_TILE_SIZE) {
    return null;
  }
  if (
    rect.bottom <= 0 ||
    rect.top >= viewport.height ||
    rect.right <= 0 ||
    rect.left >= viewport.width
  ) {
    return null;
  }

  const maxTop = Math.max(VIEWPORT_PADDING, viewport.height - VIEWPORT_PADDING);
  const minTop = Math.min(PILL_HEIGHT_GUARD, maxTop);
  const top = Math.min(Math.max(rect.bottom - HOVER_INSET, minTop), maxTop);

  const maxRight = Math.max(VIEWPORT_PADDING, viewport.width - VIEWPORT_PADDING);
  const minRight = Math.min(MIN_ANCHORED_RIGHT, maxRight);
  const left = Math.min(Math.max(rect.right - HOVER_INSET, minRight), maxRight);

  return { top: Math.round(top), left: Math.round(left) };
}

export function resolveHoveredPost(
  target: Element
): { element: Element; anchorElement: Element; url: string } | null {
  const anchor = target.closest("a[href]") as AnchorLikeElement | null;
  if (anchor) {
    const url = resolveAnchorUrl(anchor);
    if (url) {
      const mediaEl = findMediaElement(
        anchor,
        MIN_POST_TILE_SIZE,
        MIN_POST_TILE_SIZE
      );
      const anchorElement = mediaEl ?? anchor;
      const rect = anchorElement.getBoundingClientRect();
      if (rect.width >= MIN_POST_TILE_SIZE && rect.height >= MIN_POST_TILE_SIZE) {
        return { element: anchor, anchorElement, url };
      }
    }
  }

  const article = target.closest("article");
  if (article) {
    const url = findArticlePermalinkUrl(article);
    if (url) {
      return {
        element: article,
        anchorElement: findArticleAnchorElement(article),
        url,
      };
    }
  }

  let current: Element | null = target;
  for (let depth = 0; current && depth < MAX_ANCESTOR_WALK_DEPTH; depth += 1) {
    const tag = current.tagName?.toUpperCase();
    if (tag === "MAIN" || tag === "BODY" || tag === "HTML") {
      break;
    }

    const rect = current.getBoundingClientRect?.();
    if (rect && rect.width > MAX_CARD_WIDTH) {
      break;
    }

    const mediaEl = findMediaElement(
      current,
      MIN_FALLBACK_MEDIA_WIDTH,
      MIN_FALLBACK_MEDIA_HEIGHT
    );
    if (mediaEl) {
      const url = findUniqueContainerPostUrl(current);
      if (url) {
        return {
          element: current,
          anchorElement: mediaEl,
          url,
        };
      }
    }

    current = current.parentElement;
  }

  return null;
}

function pushHttpUrl(target: Set<string>, raw: unknown) {
  if (typeof raw !== "string") return;
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    target.add(trimmed);
  }
}

function extractSrcsetUrls(rawSrcset: string, target: Set<string>) {
  for (const part of rawSrcset.split(/,\s*(?=https?:\/\/)/i)) {
    const candidate = part.trim().split(/\s+/, 1)[0];
    pushHttpUrl(target, candidate);
  }
}

function collectElementMediaUrls(el: MediaLikeElement, target: Set<string>) {
  pushHttpUrl(target, el.currentSrc);
  pushHttpUrl(target, el.src);
  pushHttpUrl(target, el.getAttribute?.("src"));

  const isVideo = el.tagName?.toUpperCase() === "VIDEO" || "poster" in el;
  if (isVideo) {
    pushHttpUrl(target, el.poster);
    pushHttpUrl(target, el.getAttribute?.("poster"));
    for (const source of Array.from(el.querySelectorAll?.("source[src]") ?? [])) {
      const sourceEl = source as MediaLikeElement;
      pushHttpUrl(target, sourceEl.src);
      pushHttpUrl(target, sourceEl.getAttribute?.("src"));
    }
  }

  const rawSrcset = el.srcset || el.getAttribute?.("srcset");
  if (typeof rawSrcset === "string" && rawSrcset.length > 0) {
    extractSrcsetUrls(rawSrcset, target);
  }
}

function parseTimeAttr(el: Element): number | null {
  const raw = el.getAttribute?.("datetime");
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null;
}

/** Collects visible story media URLs and header timestamps around the active viewer. */
export function collectStoryScreenHints(
  root: Pick<ParentNode, "querySelectorAll">,
  viewport: { width: number; height: number }
): StoryScreenHints {
  const mediaNodes = Array.from(root.querySelectorAll?.("video, img") ?? []).map((el) => ({
    el: el as MediaLikeElement,
    rect: el.getBoundingClientRect(),
  }));

  const viewportCenterX = viewport.width / 2;
  const visibleCandidates = mediaNodes
    .filter(({ rect }) => {
      if (rect.width < MIN_STORY_MEDIA_WIDTH || rect.height < MIN_STORY_MEDIA_HEIGHT) {
        return false;
      }
      const visW = Math.min(rect.right, viewport.width) - Math.max(rect.left, 0);
      const visH = Math.min(rect.bottom, viewport.height) - Math.max(rect.top, 0);
      return visW > 0 && visH > 0;
    })
    .map((entry) => {
      const visW = Math.min(entry.rect.right, viewport.width) - Math.max(entry.rect.left, 0);
      const visH = Math.min(entry.rect.bottom, viewport.height) - Math.max(entry.rect.top, 0);
      const centerDist = Math.abs((entry.rect.left + entry.rect.right) / 2 - viewportCenterX);
      return { ...entry, visArea: visW * visH, centerDist };
    });

  const centeredCandidates = visibleCandidates.filter(
    (entry) => entry.centerDist <= viewport.width * STORY_CENTER_BAND_RATIO
  );
  const pool = centeredCandidates.length > 0 ? centeredCandidates : visibleCandidates;

  let primary: (typeof pool)[number] | null = null;
  for (const candidate of pool) {
    if (!primary) {
      primary = candidate;
      continue;
    }
    const maxArea = Math.max(candidate.visArea, primary.visArea);
    if (Math.abs(candidate.visArea - primary.visArea) <= maxArea * STORY_AREA_TIE_RATIO) {
      if (candidate.centerDist < primary.centerDist) {
        primary = candidate;
      }
    } else if (candidate.visArea > primary.visArea) {
      primary = candidate;
    }
  }

  const mediaUrlSet = new Set<string>();
  if (primary) {
    const primaryRect = primary.rect;
    const primaryArea = primaryRect.width * primaryRect.height;
    for (const { el, rect } of mediaNodes) {
      if (rect.width < MIN_STORY_OVERLAP_MEDIA_SIZE || rect.height < MIN_STORY_OVERLAP_MEDIA_SIZE) {
        continue;
      }
      const interW = Math.min(rect.right, primaryRect.right) - Math.max(rect.left, primaryRect.left);
      const interH = Math.min(rect.bottom, primaryRect.bottom) - Math.max(rect.top, primaryRect.top);
      const interArea = interW > 0 && interH > 0 ? interW * interH : 0;
      const minArea = Math.min(rect.width * rect.height, primaryArea);
      if (minArea > 0 && interArea / minArea >= STORY_OVERLAP_MIN_RATIO) {
        collectElementMediaUrls(el, mediaUrlSet);
      }
    }
  }

  const timeSet = new Set<number>();
  const timeNodes = Array.from(root.querySelectorAll?.("time[datetime]") ?? []);
  if (primary) {
    const { left, right, bottom } = primary.rect;
    for (const el of timeNodes) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) continue;
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      if (
        cx >= left - STORY_TIME_X_PAD &&
        cx <= right + STORY_TIME_X_PAD &&
        cy >= 0 &&
        cy <= bottom + STORY_TIME_BOTTOM_PAD
      ) {
        const ts = parseTimeAttr(el);
        if (ts !== null) timeSet.add(ts);
      }
    }
  } else {
    const fallbackTimes = new Set<number>();
    for (const el of timeNodes) {
      const ts = parseTimeAttr(el);
      if (ts !== null) fallbackTimes.add(ts);
    }
    if (fallbackTimes.size === 1) {
      for (const ts of fallbackTimes) timeSet.add(ts);
    }
  }

  return {
    mediaUrls: Array.from(mediaUrlSet),
    takenAtTimestamps: Array.from(timeSet),
  };
}
