export const ALLOWED_INSTAGRAM_HOSTS = new Set([
  "instagram.com",
  "www.instagram.com",
  "m.instagram.com",
  "instagr.am",
]);

export const ALLOWED_INSTAGRAM_ORIGINS = new Set([
  "https://www.instagram.com",
  "https://instagram.com",
  "https://m.instagram.com",
]);

export const RESERVED_INSTAGRAM_SEGMENTS = new Set([
  "p",
  "reel",
  "reels",
  "tv",
  "stories",
  "explore",
  "accounts",
  "direct",
  "share",
  "audio",
  "highlights",
]);

export const INSTAGRAM_USERNAME_RE = /^(?!.*\.\.)[A-Za-z0-9_](?:[A-Za-z0-9._]{0,28}[A-Za-z0-9_])?$/;

const MAX_RAW_URL_LENGTH = 8192;
const MAX_CANONICAL_URL_LENGTH = 2048;

const POST_PATH_RE = /^\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/?$/;
const SHARE_PATH_RE = /^\/share\/(?:(p|reel)\/)?([A-Za-z0-9_-]+)\/?$/;
const USER_POST_PATH_RE = /^\/([^/]+)\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/?$/;
const DOT_SEGMENT_RE = /(?:^|\/)\.\.?(?:\/|$)/;

export const INSTAGRAM_SHORTCODE_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const MAX_STANDARD_SHORTCODE_LEN = 28;

export function validateInstagramUsername(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let candidate = raw.trim();
  if (candidate.startsWith("@")) {
    candidate = candidate.slice(1);
  }
  if (
    !candidate ||
    candidate.includes("..") ||
    RESERVED_INSTAGRAM_SEGMENTS.has(candidate.toLowerCase()) ||
    !INSTAGRAM_USERNAME_RE.test(candidate)
  ) {
    return null;
  }
  return candidate.toLowerCase();
}

export function normalizeInstagramPostUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string") return null;

  const cleaned = rawUrl.trim();
  if (!cleaned || cleaned.length > MAX_RAW_URL_LENGTH || /[\r\n\t]/.test(cleaned)) {
    return null;
  }

  // Reject explicit ports (:80, :443, :8443), userinfo (@), and raw dot segments (/./, /../)
  // before WHATWG URL normalization strips or resolves them.
  const schemeMatch = /^https?:\/\//i.exec(cleaned);
  if (!schemeMatch) return null;

  const afterScheme = cleaned.slice(schemeMatch[0].length);
  const pathStart = afterScheme.search(/[/?#]/);
  const rawAuthority = pathStart === -1 ? afterScheme : afterScheme.slice(0, pathStart);
  if (!rawAuthority || rawAuthority.includes("@") || rawAuthority.includes(":")) {
    return null;
  }

  const restAfterAuthority = pathStart === -1 ? "" : afterScheme.slice(pathStart);
  const rawPath = restAfterAuthority.split(/[?#]/, 1)[0];
  if (DOT_SEGMENT_RE.test(rawPath)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }

  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.hostname ||
    !ALLOWED_INSTAGRAM_HOSTS.has(parsed.hostname.toLowerCase()) ||
    parsed.username ||
    parsed.password ||
    parsed.port
  ) {
    return null;
  }

  const path = parsed.pathname;
  const cleanPath = path.endsWith("/") ? path : `${path}/`;
  const canonicalUrl = `https://www.instagram.com${cleanPath}`;
  if (canonicalUrl.length > MAX_CANONICAL_URL_LENGTH) {
    return null;
  }

  if (POST_PATH_RE.test(path)) {
    return canonicalUrl;
  }

  const shareMatch = SHARE_PATH_RE.exec(path);
  if (shareMatch) {
    const [, kind, code] = shareMatch;
    if (!kind && RESERVED_INSTAGRAM_SEGMENTS.has(code.toLowerCase())) {
      return null;
    }
    return canonicalUrl;
  }

  const userPostMatch = USER_POST_PATH_RE.exec(path);
  if (userPostMatch) {
    const [, usernameSegment] = userPostMatch;
    if (validateInstagramUsername(usernameSegment) === null) {
      return null;
    }
    return canonicalUrl;
  }

  return null;
}

export function extractInstagramProfileUsername(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string") return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!ALLOWED_INSTAGRAM_HOSTS.has(parsed.hostname.toLowerCase()) || parsed.port) {
    return null;
  }
  const match = /^\/([^/]+)\/?$/.exec(parsed.pathname);
  return match ? validateInstagramUsername(match[1]) : null;
}

// The first story opened sits at /stories/{username}/ with no media id; highlights aren't matched.
export function parseInstagramStoryUrl(
  rawUrl: unknown
): { url: string; username: string; mediaId: string | null } | null {
  if (typeof rawUrl !== "string") return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!ALLOWED_INSTAGRAM_HOSTS.has(parsed.hostname.toLowerCase()) || parsed.port) {
    return null;
  }
  const match = /^\/stories\/([^/]+)(?:\/(\d{1,25}))?\/?$/.exec(parsed.pathname);
  const username = match ? validateInstagramUsername(match[1]) : null;
  if (!match || !username) return null;
  const mediaId = match[2] ?? null;
  return {
    url: `https://www.instagram.com/stories/${username}/${mediaId ? `${mediaId}/` : ""}`,
    username,
    mediaId,
  };
}

export function isAllowedInstagramOrigin(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    return ALLOWED_INSTAGRAM_ORIGINS.has(new URL(rawUrl).origin);
  } catch {
    return false;
  }
}

export function extractInstagramShortcode(rawUrl: unknown): string | null {
  const canonicalUrl = normalizeInstagramPostUrl(rawUrl);
  if (!canonicalUrl) return null;

  const pathname = new URL(canonicalUrl).pathname;
  if (SHARE_PATH_RE.test(pathname)) {
    return null;
  }

  const postMatch = POST_PATH_RE.exec(pathname);
  if (postMatch) {
    return postMatch[1];
  }

  const userPostMatch = USER_POST_PATH_RE.exec(pathname);
  if (userPostMatch && validateInstagramUsername(userPostMatch[1]) !== null) {
    return userPostMatch[2];
  }

  return null;
}

export function shortcodeToMediaId(shortcode: string | null): string | null {
  if (typeof shortcode !== "string" || shortcode.length === 0 || shortcode.length > MAX_STANDARD_SHORTCODE_LEN) {
    return null;
  }

  let id = 0n;
  for (let i = 0; i < shortcode.length; i += 1) {
    const index = INSTAGRAM_SHORTCODE_ALPHABET.indexOf(shortcode[i]);
    if (index === -1) {
      return null;
    }
    id = id * 64n + BigInt(index);
  }

  if (id <= 0n) {
    return null;
  }

  return id.toString();
}
