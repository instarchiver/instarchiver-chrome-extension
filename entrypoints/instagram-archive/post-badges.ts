import type { PostArchiveStatus } from "@/lib/instagram/profile";

// Badges live in Instagram's own DOM, outside the shadow root, so they use inline styles.
const TILE_ATTR = "data-instarchiver-tile";
const BADGE_ATTR = "data-instarchiver-badge";

const BADGES: Record<PostArchiveStatus, { label: string; background: string }> = {
  queued: { label: "Waiting", background: "rgba(24, 24, 27, 0.72)" },
  archiving: { label: "Archiving...", background: "#4f46e5" },
  created: { label: "Archived", background: "#047857" },
  existing: { label: "Already archived", background: "#047857" },
  failed: { label: "Failed", background: "#b91c1c" },
};

export function applyPostBadge(tile: HTMLElement, status: PostArchiveStatus, error?: string) {
  let badge = tile.querySelector<HTMLElement>(`:scope > [${BADGE_ATTR}]`);
  if (!badge) {
    badge = document.createElement("span");
    badge.setAttribute(BADGE_ATTR, "");
    Object.assign(badge.style, {
      position: "absolute",
      top: "8px",
      left: "8px",
      zIndex: "2",
      padding: "3px 8px",
      borderRadius: "999px",
      color: "#ffffff",
      font: "600 12px/1.4 system-ui, -apple-system, sans-serif",
      boxShadow: "0 1px 3px rgba(0, 0, 0, 0.3)",
      pointerEvents: "none",
    });
    tile.append(badge);
  }
  if (!tile.hasAttribute(TILE_ATTR)) {
    // Remember the original inline position so clearPostBadges can restore it.
    tile.setAttribute(TILE_ATTR, tile.style.position);
    if (getComputedStyle(tile).position === "static") tile.style.position = "relative";
  }

  const { label, background } = BADGES[status];
  badge.textContent = label;
  badge.style.background = background;
  badge.title = status === "failed" && error ? error : "";
  tile.style.outline = status === "archiving" ? `3px solid ${background}` : "";
  tile.style.outlineOffset = status === "archiving" ? "-3px" : "";
}

export function clearPostBadges(root: ParentNode = document) {
  for (const tile of Array.from(root.querySelectorAll<HTMLElement>(`[${TILE_ATTR}]`))) {
    tile.querySelector(`:scope > [${BADGE_ATTR}]`)?.remove();
    tile.style.position = tile.getAttribute(TILE_ATTR) ?? "";
    tile.style.outline = "";
    tile.style.outlineOffset = "";
    tile.removeAttribute(TILE_ATTR);
  }
}
