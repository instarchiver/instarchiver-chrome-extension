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
