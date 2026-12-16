import {
  ALLOWED_INSTAGRAM_ORIGINS,
  extractInstagramShortcode,
  normalizeInstagramPostUrl,
  parseInstagramStoryUrl,
  shortcodeToMediaId,
} from "./url";

export type InstagramMetadataSource =
  | "api_v1_media_info"
  | "api_v1_reels_media"
  | "web_a1_json"
  | "document_script_json"
  | "html_ssr_json";

export interface InstagramMediaCandidate {
  url: string;
  width: number | null;
  height: number | null;
}

export interface InstagramVideoVersion {
  url: string;
  width: number | null;
  height: number | null;
  type: number | null;
}

export interface InstagramMediaAsset {
  index: number;
  id: string | null;
  pk: string | null;
  mediaType: "image" | "video" | "unknown";
  width: number | null;
  height: number | null;
  imageUrl: string | null;
  videoUrl: string | null;
  videoDuration: number | null;
  hasAudio: boolean | null;
  accessibilityCaption: string | null;
  imageCandidates: InstagramMediaCandidate[];
  videoVersions: InstagramVideoVersion[];
}

export interface InstagramPostOwner {
  id: string | null;
  username: string | null;
  fullName: string | null;
  isPrivate: boolean | null;
  isVerified: boolean | null;
  profilePicUrl: string | null;
}

export interface InstagramPostLocation {
  id: string | null;
  name: string | null;
  shortName: string | null;
  address: string | null;
  city: string | null;
  lat: number | null;
  lng: number | null;
}

export interface InstagramPostMusic {
  title: string | null;
  artist: string | null;
  audioId: string | null;
  isOriginalAudio: boolean | null;
}

export interface InstagramTaggedUser {
  id: string | null;
  username: string | null;
  fullName: string | null;
  x: number | null;
  y: number | null;
}

export interface InstagramPostMetadata {
  source: InstagramMetadataSource;
  fetchedAt: string;
  url: string;
  id: string | null;
  pk: string | null;
  shortcode: string | null;
  mediaType: "image" | "video" | "carousel" | "unknown";
  productType: string | null;
  isPrivateAccount: boolean | null;
  takenAt: number | null;
  takenAtIso: string | null;
  caption: string | null;
  accessibilityCaption: string | null;
  owner: InstagramPostOwner | null;
  coauthors: InstagramPostOwner[];
  metrics: {
    likeCount: number | null;
    commentCount: number | null;
    playCount: number | null;
    viewCount: number | null;
    reshareCount: number | null;
  };
  dimensions: {
    width: number | null;
    height: number | null;
  };
  location: InstagramPostLocation | null;
  music: InstagramPostMusic | null;
  taggedUsers: InstagramTaggedUser[];
  media: InstagramMediaAsset[];
  raw: Record<string, unknown>;
}

export interface MetadataAttempt {
  strategy: InstagramMetadataSource;
  status?: number;
  reason: string;
}

export interface VisibleStoryHints {
  mediaUrls?: string[];
  takenAtTimestamps?: number[];
}

export type InstagramMetadataFetchResult =
  | { ok: true; metadata: InstagramPostMetadata }
  | {
      ok: false;
      code?: "RATE_LIMITED";
      retryAfterSeconds?: number;
      error: string;
      attempts: MetadataAttempt[];
    };

export interface FetchMetadataDeps {
  fetchFn?: typeof fetch;
  origin?: string;
  currentPageUrl?: string;
  cookie?: string;
  doc?: Pick<Document, "querySelectorAll">;
  timeoutMs?: number;
}

const DEFAULT_IG_ORIGIN = "https://www.instagram.com";
const DEFAULT_IG_APP_ID = "936619743392459";
const DEFAULT_ASBD_ID = "129477";
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_SEARCH_DEPTH = 25;
const MAX_VISITED_NODES = 15_000;
const EXTENDED_SHORTCODE_MIN_LEN = 15;
const SHORTCODE_PREFIX_LEN = 11;

const IG_APP_ID_PATTERNS = [/"X-IG-App-ID"\s*:\s*"(\d+)"/, /"appId"\s*:\s*"(\d+)"/];
const SCRIPT_TAG_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
const JSON_SCRIPT_TYPE_RE = /\btype\s*=\s*(?:"application\/json"|'application\/json'|application\/json\b)/i;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  if (typeof value === "string") {
    return value.length > 0 ? value : null;
  }
  if (typeof value === "number" || typeof value === "bigint") {
    return String(value);
  }
  return null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return null;
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function toRecordArray(value: unknown): JsonRecord[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function resolveArea(width: number | null, height: number | null): number {
  return width !== null && height !== null ? width * height : 0;
}

function pickBestMediaEntry<T extends { url: string; width: number | null; height: number | null }>(
  entries: T[]
): T | null {
  if (entries.length === 0) return null;
  let best = entries[0];
  let bestArea = resolveArea(best.width, best.height);
  for (let i = 1; i < entries.length; i += 1) {
    const area = resolveArea(entries[i].width, entries[i].height);
    if (area > bestArea) {
      best = entries[i];
      bestArea = area;
    }
  }
  return best;
}

function shortcodeMatches(candidateCode: string | null, shortcode: string | null): boolean {
  if (!candidateCode || !shortcode) return false;
  if (candidateCode === shortcode) return true;
  if (shortcode.length >= EXTENDED_SHORTCODE_MIN_LEN) {
    return candidateCode === shortcode.slice(0, SHORTCODE_PREFIX_LEN);
  }
  return false;
}

function hasMediaSignals(obj: JsonRecord): boolean {
  return (
    "image_versions2" in obj ||
    "video_versions" in obj ||
    "carousel_media" in obj ||
    "display_url" in obj ||
    "media_type" in obj
  );
}

export function getCookieValue(cookieStr: string, name: string): string | null {
  if (!cookieStr || !name) return null;
  const parts = cookieStr.split(";");
  for (const part of parts) {
    const eqIndex = part.indexOf("=");
    if (eqIndex === -1) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key !== name) continue;
    const rawValue = part.slice(eqIndex + 1).trim();
    if (!rawValue) return null;
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return null;
}

export function detectIgAppId(doc?: Pick<Document, "querySelectorAll">): string {
  if (!doc) return DEFAULT_IG_APP_ID;
  try {
    const scripts = doc.querySelectorAll("script");
    for (const script of scripts) {
      const content = script.textContent;
      if (!content) continue;
      for (const pattern of IG_APP_ID_PATTERNS) {
        const match = pattern.exec(content);
        if (match?.[1]) {
          return match[1];
        }
      }
    }
  } catch {
    return DEFAULT_IG_APP_ID;
  }
  return DEFAULT_IG_APP_ID;
}

export function parseInstagramJson(rawText: string): unknown {
  const cleaned = rawText.replace(/^\s*for\s*\(\s*;\s*;\s*\)\s*;\s*/, "").trim();
  if (!cleaned) {
    throw new Error("Empty JSON response");
  }
  return JSON.parse(cleaned);
}

export function extractScriptsFromHtml(html: string): string[] {
  const results: string[] = [];
  for (const match of html.matchAll(SCRIPT_TAG_RE)) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    if (JSON_SCRIPT_TYPE_RE.test(attrs) && body.trim().length > 0) {
      results.push(body);
    }
  }
  return results;
}

export function extractMediaFromScriptJson(
  root: unknown,
  shortcode: string | null
): Record<string, unknown> | null {
  const visited = new WeakSet<object>();
  let visitedCount = 0;

  function search(node: unknown, depth: number): JsonRecord | null {
    if (depth > MAX_SEARCH_DEPTH || visitedCount >= MAX_VISITED_NODES) {
      return null;
    }
    if (typeof node !== "object" || node === null) {
      return null;
    }
    if (visited.has(node)) {
      return null;
    }
    visited.add(node);
    visitedCount += 1;

    if (Array.isArray(node)) {
      for (const item of node) {
        const found = search(item, depth + 1);
        if (found) return found;
      }
      return null;
    }

    const record = node as JsonRecord;

    const webInfo = record.xdt_api__v1__media__shortcode__web_info;
    if (isRecord(webInfo)) {
      const items = toRecordArray(webInfo.items);
      if (items.length > 0) {
        const matching = shortcode
          ? items.find((item) => shortcodeMatches(asString(item.code), shortcode))
          : undefined;
        return matching ?? items[0];
      }
    }

    if (isRecord(record.xdt_shortcode_media)) {
      return record.xdt_shortcode_media;
    }
    if (isRecord(record.shortcode_media)) {
      return record.shortcode_media;
    }

    if (Array.isArray(record.items)) {
      const items = toRecordArray(record.items);
      if (items.length > 0) {
        if (shortcode) {
          const matching = items.find((item) => shortcodeMatches(asString(item.code), shortcode));
          if (matching && hasMediaSignals(matching)) {
            return matching;
          }
        } else if (hasMediaSignals(items[0])) {
          return items[0];
        }
      }
    }

    const nodeCode = asString(record.code) ?? asString(record.shortcode);
    if (shortcode && shortcodeMatches(nodeCode, shortcode) && hasMediaSignals(record)) {
      return record;
    }

    for (const value of Object.values(record)) {
      const found = search(value, depth + 1);
      if (found) return found;
    }

    return null;
  }

  return search(root, 0);
}

function normalizeOwner(rawOwner: unknown): InstagramPostOwner | null {
  if (!isRecord(rawOwner)) return null;
  return {
    id: asString(rawOwner.pk) ?? asString(rawOwner.id),
    username: asString(rawOwner.username),
    fullName: asString(rawOwner.full_name),
    isPrivate: asBoolean(rawOwner.is_private),
    isVerified: asBoolean(rawOwner.is_verified),
    profilePicUrl: asString(rawOwner.profile_pic_url) ?? asString(rawOwner.profile_pic_url_hd),
  };
}

function normalizeLocation(rawLocation: unknown): InstagramPostLocation | null {
  if (!isRecord(rawLocation)) return null;
  return {
    id: asString(rawLocation.pk) ?? asString(rawLocation.id),
    name: asString(rawLocation.name),
    shortName: asString(rawLocation.short_name),
    address: asString(rawLocation.address),
    city: asString(rawLocation.city),
    lat: asNumber(rawLocation.lat),
    lng: asNumber(rawLocation.lng),
  };
}

function normalizeMusic(rawItem: JsonRecord): InstagramPostMusic | null {
  if (isRecord(rawItem.clips_metadata)) {
    const clipsMeta = rawItem.clips_metadata;
    if (isRecord(clipsMeta.music_info)) {
      const assetInfo = isRecord(clipsMeta.music_info.music_asset_info)
        ? clipsMeta.music_info.music_asset_info
        : null;
      if (assetInfo) {
        return {
          title: asString(assetInfo.title),
          artist: asString(assetInfo.display_artist),
          audioId: asString(assetInfo.audio_id) ?? asString(assetInfo.id),
          isOriginalAudio: false,
        };
      }
    }
    if (isRecord(clipsMeta.original_sound_info)) {
      const orig = clipsMeta.original_sound_info;
      const artistObj = isRecord(orig.ig_artist) ? orig.ig_artist : null;
      return {
        title: asString(orig.original_audio_title) ?? "Original audio",
        artist: artistObj ? asString(artistObj.username) : null,
        audioId: asString(orig.audio_asset_id),
        isOriginalAudio: true,
      };
    }
  }

  if (isRecord(rawItem.clips_music_attribution_info)) {
    const attr = rawItem.clips_music_attribution_info;
    return {
      title: asString(attr.song_name),
      artist: asString(attr.artist_name),
      audioId: asString(attr.audio_id),
      isOriginalAudio: asBoolean(attr.uses_original_audio),
    };
  }

  return null;
}

function normalizeTaggedUsers(rawItem: JsonRecord): InstagramTaggedUser[] {
  const result: InstagramTaggedUser[] = [];

  if (isRecord(rawItem.usertags)) {
    for (const entry of toRecordArray(rawItem.usertags.in)) {
      const user = isRecord(entry.user) ? entry.user : null;
      const pos = Array.isArray(entry.position) ? entry.position : [];
      result.push({
        id: user ? (asString(user.pk) ?? asString(user.id)) : null,
        username: user ? asString(user.username) : null,
        fullName: user ? asString(user.full_name) : null,
        x: asNumber(pos[0]),
        y: asNumber(pos[1]),
      });
    }
  }

  if (isRecord(rawItem.edge_media_to_tagged_user)) {
    for (const edge of toRecordArray(rawItem.edge_media_to_tagged_user.edges)) {
      if (!isRecord(edge.node)) continue;
      const node = edge.node;
      const user = isRecord(node.user) ? node.user : null;
      result.push({
        id: user ? (asString(user.id) ?? asString(user.pk)) : null,
        username: user ? asString(user.username) : null,
        fullName: user ? asString(user.full_name) : null,
        x: asNumber(node.x),
        y: asNumber(node.y),
      });
    }
  }

  return result;
}

function extractImageCandidates(item: JsonRecord): InstagramMediaCandidate[] {
  const seen = new Set<string>();
  const candidates: InstagramMediaCandidate[] = [];

  function pushCandidate(url: string | null, width: number | null, height: number | null) {
    if (!url || seen.has(url)) return;
    seen.add(url);
    candidates.push({ url, width, height });
  }

  if (isRecord(item.image_versions2)) {
    for (const entry of toRecordArray(item.image_versions2.candidates)) {
      pushCandidate(asString(entry.url), asNumber(entry.width), asNumber(entry.height));
    }
  }

  for (const entry of toRecordArray(item.display_resources)) {
    pushCandidate(
      asString(entry.src),
      asNumber(entry.config_width),
      asNumber(entry.config_height)
    );
  }

  const dims = isRecord(item.dimensions) ? item.dimensions : null;
  pushCandidate(
    asString(item.display_url),
    dims ? asNumber(dims.width) : asNumber(item.original_width),
    dims ? asNumber(dims.height) : asNumber(item.original_height)
  );

  return candidates;
}

function extractVideoVersions(item: JsonRecord): InstagramVideoVersion[] {
  const versions: InstagramVideoVersion[] = [];

  for (const entry of toRecordArray(item.video_versions)) {
    const url = asString(entry.url);
    if (!url) continue;
    versions.push({
      url,
      width: asNumber(entry.width),
      height: asNumber(entry.height),
      type: asNumber(entry.type),
    });
  }

  const directVideoUrl = asString(item.video_url);
  if (directVideoUrl && !versions.some((v) => v.url === directVideoUrl)) {
    const dims = isRecord(item.dimensions) ? item.dimensions : null;
    versions.push({
      url: directVideoUrl,
      width: dims ? asNumber(dims.width) : asNumber(item.original_width),
      height: dims ? asNumber(dims.height) : asNumber(item.original_height),
      type: null,
    });
  }

  return versions;
}

function inferAssetMediaType(
  item: JsonRecord,
  videoVersions: InstagramVideoVersion[],
  imageCandidates: InstagramMediaCandidate[]
): "image" | "video" | "unknown" {
  const v1Type = asNumber(item.media_type);
  if (v1Type === 2) return "video";
  if (v1Type === 1) return "image";
  if (item.__typename === "GraphVideo" || item.is_video === true) return "video";
  if (item.__typename === "GraphImage" || item.is_video === false) return "image";
  if (videoVersions.length > 0) return "video";
  if (imageCandidates.length > 0) return "image";
  return "unknown";
}

function normalizeMediaAsset(item: JsonRecord, index: number): InstagramMediaAsset {
  const imageCandidates = extractImageCandidates(item);
  const videoVersions = extractVideoVersions(item);
  const bestImage = pickBestMediaEntry(imageCandidates);
  const bestVideo = pickBestMediaEntry(videoVersions);
  const dims = isRecord(item.dimensions) ? item.dimensions : null;

  const width =
    asNumber(item.original_width) ??
    (dims ? asNumber(dims.width) : null) ??
    bestVideo?.width ??
    bestImage?.width ??
    null;
  const height =
    asNumber(item.original_height) ??
    (dims ? asNumber(dims.height) : null) ??
    bestVideo?.height ??
    bestImage?.height ??
    null;

  return {
    index,
    id: asString(item.id),
    pk: asString(item.pk),
    mediaType: inferAssetMediaType(item, videoVersions, imageCandidates),
    width,
    height,
    imageUrl: bestImage?.url ?? null,
    videoUrl: bestVideo?.url ?? null,
    videoDuration: asNumber(item.video_duration),
    hasAudio: asBoolean(item.has_audio),
    accessibilityCaption: asString(item.accessibility_caption),
    imageCandidates,
    videoVersions,
  };
}

function extractPostMediaAssets(rawItem: JsonRecord): InstagramMediaAsset[] {
  const v1Carousel = toRecordArray(rawItem.carousel_media);
  if (v1Carousel.length > 0) {
    return v1Carousel.map((child, index) => normalizeMediaAsset(child, index));
  }

  if (isRecord(rawItem.edge_sidecar_to_children)) {
    const nodes = toRecordArray(rawItem.edge_sidecar_to_children.edges)
      .map((edge) => edge.node)
      .filter(isRecord);
    if (nodes.length > 0) {
      return nodes.map((node, index) => normalizeMediaAsset(node, index));
    }
  }

  return [normalizeMediaAsset(rawItem, 0)];
}

function extractCaption(rawItem: JsonRecord): string | null {
  if (isRecord(rawItem.caption)) {
    return asString(rawItem.caption.text);
  }
  if (typeof rawItem.caption === "string" && rawItem.caption.length > 0) {
    return rawItem.caption;
  }
  if (isRecord(rawItem.edge_media_to_caption)) {
    const edges = toRecordArray(rawItem.edge_media_to_caption.edges);
    if (edges.length > 0 && isRecord(edges[0].node)) {
      return asString(edges[0].node.text);
    }
  }
  return null;
}

function extractEdgeCount(container: unknown): number | null {
  return isRecord(container) ? asNumber(container.count) : null;
}

function resolvePostMediaType(
  rawItem: JsonRecord,
  media: InstagramMediaAsset[]
): "image" | "video" | "carousel" | "unknown" {
  const v1Type = asNumber(rawItem.media_type);
  if (v1Type === 8 || rawItem.__typename === "GraphSidecar" || media.length > 1) {
    return "carousel";
  }
  if (v1Type === 2 || rawItem.__typename === "GraphVideo" || rawItem.is_video === true) {
    return "video";
  }
  if (v1Type === 1 || rawItem.__typename === "GraphImage" || rawItem.is_video === false) {
    return "image";
  }
  if (media[0]?.mediaType === "video") return "video";
  if (media[0]?.mediaType === "image") return "image";
  return "unknown";
}

export function normalizeInstagramMediaItem(
  rawItem: Record<string, unknown>,
  context: {
    url: string;
    source: InstagramMetadataSource;
    fetchedAt?: string;
  }
): InstagramPostMetadata {
  const media = extractPostMediaAssets(rawItem);
  const owner = normalizeOwner(rawItem.user) ?? normalizeOwner(rawItem.owner);
  const coauthors = toRecordArray(rawItem.coauthor_producers)
    .map(normalizeOwner)
    .filter((entry): entry is InstagramPostOwner => entry !== null);

  const takenAt = asNumber(rawItem.taken_at) ?? asNumber(rawItem.taken_at_timestamp);
  const takenAtIso =
    takenAt !== null ? new Date(takenAt * 1000).toISOString() : null;

  const dims = isRecord(rawItem.dimensions) ? rawItem.dimensions : null;
  const primaryMedia = media[0];
  const width =
    asNumber(rawItem.original_width) ??
    (dims ? asNumber(dims.width) : null) ??
    primaryMedia?.width ??
    null;
  const height =
    asNumber(rawItem.original_height) ??
    (dims ? asNumber(dims.height) : null) ??
    primaryMedia?.height ??
    null;

  const shortcode =
    asString(rawItem.code) ??
    asString(rawItem.shortcode) ??
    extractInstagramShortcode(context.url);
  const pk =
    asString(rawItem.pk) ??
    asString(rawItem.id) ??
    (shortcode ? shortcodeToMediaId(shortcode) : null);

  return {
    source: context.source,
    fetchedAt: context.fetchedAt ?? new Date().toISOString(),
    url: context.url,
    id: asString(rawItem.id),
    pk,
    shortcode,
    mediaType: resolvePostMediaType(rawItem, media),
    productType: asString(rawItem.product_type),
    isPrivateAccount: owner?.isPrivate ?? null,
    takenAt,
    takenAtIso,
    caption: extractCaption(rawItem),
    accessibilityCaption:
      asString(rawItem.accessibility_caption) ?? primaryMedia?.accessibilityCaption ?? null,
    owner,
    coauthors,
    metrics: {
      likeCount:
        asNumber(rawItem.like_count) ?? extractEdgeCount(rawItem.edge_media_preview_like),
      commentCount:
        asNumber(rawItem.comment_count) ??
        extractEdgeCount(rawItem.edge_media_to_parent_comment) ??
        extractEdgeCount(rawItem.edge_media_to_comment),
      playCount: asNumber(rawItem.play_count) ?? asNumber(rawItem.video_play_count),
      viewCount: asNumber(rawItem.view_count) ?? asNumber(rawItem.video_view_count),
      reshareCount: asNumber(rawItem.reshare_count),
    },
    dimensions: { width, height },
    location: normalizeLocation(rawItem.location),
    music: normalizeMusic(rawItem),
    taggedUsers: normalizeTaggedUsers(rawItem),
    media,
    raw: rawItem,
  };
}

function buildInstagramHeaders(cookie: string, doc?: Pick<Document, "querySelectorAll">): Headers {
  const headers = new Headers({
    Accept: "*/*",
    "X-IG-App-ID": detectIgAppId(doc),
    "X-Requested-With": "XMLHttpRequest",
    "X-ASBD-ID": DEFAULT_ASBD_ID,
  });
  const csrfToken = getCookieValue(cookie, "csrftoken");
  if (csrfToken) {
    headers.set("X-CSRFToken", csrfToken);
  }
  return headers;
}

function extractCandidateFromA1Payload(payload: unknown): JsonRecord | null {
  if (!isRecord(payload)) return null;

  const topItems = toRecordArray(payload.items);
  if (topItems.length > 0) return topItems[0];

  if (isRecord(payload.graphql) && isRecord(payload.graphql.shortcode_media)) {
    return payload.graphql.shortcode_media;
  }

  if (isRecord(payload.data)) {
    if (isRecord(payload.data.xdt_shortcode_media)) {
      return payload.data.xdt_shortcode_media;
    }
    if (isRecord(payload.data.xdt_api__v1__media__shortcode__web_info)) {
      const items = toRecordArray(payload.data.xdt_api__v1__media__shortcode__web_info.items);
      if (items.length > 0) return items[0];
    }
  }

  return null;
}

function scriptTextMatchesPost(text: string, shortcode: string | null): boolean {
  if (shortcode) {
    if (text.includes(shortcode)) return true;
    if (
      shortcode.length >= EXTENDED_SHORTCODE_MIN_LEN &&
      text.includes(shortcode.slice(0, SHORTCODE_PREFIX_LEN))
    ) {
      return true;
    }
  }
  return (
    text.includes("xdt_api__v1__media__shortcode__web_info") ||
    text.includes("xdt_shortcode_media") ||
    text.includes("shortcode_media")
  );
}

function findMediaInJsonTexts(texts: string[], shortcode: string | null): JsonRecord | null {
  for (const text of texts) {
    if (!scriptTextMatchesPost(text, shortcode)) continue;
    try {
      const parsed = JSON.parse(text);
      const found = extractMediaFromScriptJson(parsed, shortcode);
      if (found) return found;
    } catch {
      // Ignore malformed script blocks and keep scanning.
    }
  }
  return null;
}

export async function fetchInstagramPostMetadata(
  rawUrl: string,
  deps: FetchMetadataDeps = {}
): Promise<InstagramMetadataFetchResult> {
  const canonicalUrl = normalizeInstagramPostUrl(rawUrl);
  if (!canonicalUrl) {
    return { ok: false, error: "Invalid Instagram post URL.", attempts: [] };
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const origin =
    deps.origin && ALLOWED_INSTAGRAM_ORIGINS.has(deps.origin) ? deps.origin : DEFAULT_IG_ORIGIN;
  const cookie = deps.cookie ?? "";
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const igHeaders = buildInstagramHeaders(cookie, deps.doc);
  const pathname = new URL(canonicalUrl).pathname;
  const shortcode = extractInstagramShortcode(canonicalUrl);
  const attempts: MetadataAttempt[] = [];

  // Strategy 1: private/logged-in REST endpoint by decoded numeric media ID.
  if (shortcode) {
    const decodeInput =
      shortcode.length >= EXTENDED_SHORTCODE_MIN_LEN
        ? shortcode.slice(0, SHORTCODE_PREFIX_LEN)
        : shortcode;
    const mediaId = shortcodeToMediaId(decodeInput);
    if (mediaId) {
      try {
        const res = await fetchFn(`${origin}/api/v1/media/${mediaId}/info/`, {
          method: "GET",
          credentials: "include",
          headers: igHeaders,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.ok) {
          const payload = parseInstagramJson(await res.text());
          const item = isRecord(payload) ? toRecordArray(payload.items)[0] : undefined;
          if (item) {
            const returnedCode = asString(item.code);
            if (
              shortcode.length >= EXTENDED_SHORTCODE_MIN_LEN &&
              returnedCode &&
              !shortcodeMatches(returnedCode, shortcode)
            ) {
              attempts.push({
                strategy: "api_v1_media_info",
                status: res.status,
                reason: "Shortcode mismatch on extended private post ID",
              });
            } else {
              return {
                ok: true,
                metadata: normalizeInstagramMediaItem(item, {
                  url: canonicalUrl,
                  source: "api_v1_media_info",
                }),
              };
            }
          } else {
            attempts.push({
              strategy: "api_v1_media_info",
              status: res.status,
              reason: "Response contained no media item",
            });
          }
        } else {
          attempts.push({
            strategy: "api_v1_media_info",
            status: res.status,
            reason: `HTTP ${res.status}`,
          });
        }
      } catch (error) {
        attempts.push({
          strategy: "api_v1_media_info",
          reason: error instanceof Error ? error.message : "Request failed",
        });
      }
    } else {
      attempts.push({
        strategy: "api_v1_media_info",
        reason: "Could not decode media ID from shortcode",
      });
    }
  }

  // Strategy 2: same-origin web JSON endpoint (?__a=1&__d=dis), handles /share/ and extended shortcodes.
  try {
    const res = await fetchFn(`${origin}${pathname}?__a=1&__d=dis`, {
      method: "GET",
      credentials: "include",
      headers: igHeaders,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) {
      const payload = parseInstagramJson(await res.text());
      const item = extractCandidateFromA1Payload(payload);
      if (item) {
        return {
          ok: true,
          metadata: normalizeInstagramMediaItem(item, {
            url: canonicalUrl,
            source: "web_a1_json",
          }),
        };
      }
      attempts.push({
        strategy: "web_a1_json",
        status: res.status,
        reason: "Response contained no media item",
      });
    } else {
      attempts.push({
        strategy: "web_a1_json",
        status: res.status,
        reason: `HTTP ${res.status}`,
      });
    }
  } catch (error) {
    attempts.push({
      strategy: "web_a1_json",
      reason: error instanceof Error ? error.message : "Request failed",
    });
  }

  // Strategy 3a: inspect embedded JSON script tags in the current DOM if on the same post URL.
  if (deps.doc && normalizeInstagramPostUrl(deps.currentPageUrl) === canonicalUrl) {
    try {
      const scriptTexts: string[] = [];
      for (const el of deps.doc.querySelectorAll('script[type="application/json"]')) {
        if (el.textContent) {
          scriptTexts.push(el.textContent);
        }
      }
      const item = findMediaInJsonTexts(scriptTexts, shortcode);
      if (item) {
        return {
          ok: true,
          metadata: normalizeInstagramMediaItem(item, {
            url: canonicalUrl,
            source: "document_script_json",
          }),
        };
      }
      attempts.push({
        strategy: "document_script_json",
        reason: "No matching media payload found in page scripts",
      });
    } catch (error) {
      attempts.push({
        strategy: "document_script_json",
        reason: error instanceof Error ? error.message : "DOM script inspection failed",
      });
    }
  }

  // Strategy 3b: fetch post HTML SSR page with session cookies and parse JSON script blocks.
  try {
    const res = await fetchFn(`${origin}${pathname}`, {
      method: "GET",
      credentials: "include",
      headers: {
        Accept: "text/html,application/xhtml+xml",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) {
      const html = await res.text();
      const effectiveShortcode = extractInstagramShortcode(res.url) ?? shortcode;
      const scriptTexts = extractScriptsFromHtml(html);
      const item = findMediaInJsonTexts(scriptTexts, effectiveShortcode);
      if (item) {
        return {
          ok: true,
          metadata: normalizeInstagramMediaItem(item, {
            url: canonicalUrl,
            source: "html_ssr_json",
          }),
        };
      }
      attempts.push({
        strategy: "html_ssr_json",
        status: res.status,
        reason: "No matching media payload found in HTML response",
      });
    } else {
      attempts.push({
        strategy: "html_ssr_json",
        status: res.status,
        reason: `HTTP ${res.status}`,
      });
    }
  } catch (error) {
    attempts.push({
      strategy: "html_ssr_json",
      reason: error instanceof Error ? error.message : "Request failed",
    });
  }

  return {
    ok: false,
    error:
      "Could not fetch post metadata. Make sure you are logged into Instagram and have access to this post.",
    attempts,
  };
}

function mediaFileName(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.pathname.split("/").pop() || null;
  } catch {
    return null;
  }
}

const MIN_STORY_STEM_LENGTH = 12;
const STORY_TIME_TOLERANCE_SEC = 2;
const STALE_SINGLE_STORY_DIFF_SEC = 60;

function mediaFileStem(url: string): string | null {
  const fileName = mediaFileName(url);
  if (!fileName) return null;
  const stem = fileName.replace(/\.[A-Za-z0-9]{2,5}$/, "");
  return stem.length >= MIN_STORY_STEM_LENGTH ? stem : null;
}

function extractNumericMediaId(value: string | null): string | null {
  if (!value) return null;
  const match = /^(\d{1,25})(?:_\d{1,25})?$/.exec(value.trim());
  return match ? match[1] : null;
}

function isHighlightReel(reel: JsonRecord): boolean {
  const reelType = asString(reel.reel_type);
  if (reelType?.toLowerCase() === "highlight_reel") return true;
  const id = asString(reel.id);
  return Boolean(id?.toLowerCase().startsWith("highlight:"));
}

function getReelOwner(reel: JsonRecord): JsonRecord | null {
  return isRecord(reel.user) ? reel.user : isRecord(reel.owner) ? reel.owner : null;
}

function reelMatchesUsername(
  reel: JsonRecord,
  username: string,
  allowMissingOwner: boolean
): boolean {
  if (isHighlightReel(reel)) return false;
  const owner = getReelOwner(reel);
  const ownerUsername = owner ? asString(owner.username) : null;
  if (ownerUsername) {
    return ownerUsername.toLowerCase() === username.toLowerCase();
  }
  return allowMissingOwner;
}

export interface ExtractedStoryReel {
  user: JsonRecord | null;
  items: JsonRecord[];
}

function toExtractedStoryReel(
  reel: unknown,
  username: string,
  allowMissingOwner: boolean
): ExtractedStoryReel | null {
  if (!isRecord(reel) || !reelMatchesUsername(reel, username, allowMissingOwner)) {
    return null;
  }
  const items = toRecordArray(reel.items).filter(
    (item) => hasMediaSignals(item) || asString(item.pk) !== null || asString(item.id) !== null
  );
  if (items.length === 0) return null;
  return { user: getReelOwner(reel), items };
}

function createReelCollector(username: string) {
  const seenReels = new WeakSet<object>();
  const results: ExtractedStoryReel[] = [];

  function pushReel(candidate: unknown, allowMissingOwner: boolean) {
    if (!isRecord(candidate) || seenReels.has(candidate)) return;
    const extracted = toExtractedStoryReel(candidate, username, allowMissingOwner);
    if (!extracted) return;
    seenReels.add(candidate);
    results.push(extracted);
  }

  function collectFromReelsMediaField(value: unknown, allowMissingById?: string) {
    if (Array.isArray(value)) {
      for (const entry of value) {
        const allowMissing =
          allowMissingById !== undefined &&
          isRecord(entry) &&
          asString(entry.id) === allowMissingById;
        pushReel(entry, allowMissing);
      }
      return;
    }
    if (isRecord(value)) {
      for (const [key, entry] of Object.entries(value)) {
        const allowMissing =
          allowMissingById !== undefined &&
          (key === allowMissingById || (isRecord(entry) && asString(entry.id) === allowMissingById));
        pushReel(entry, allowMissing);
      }
    }
  }

  function collectFromReelsMap(value: unknown, allowMissingByKey?: string) {
    if (!isRecord(value)) return;
    if (allowMissingByKey !== undefined && allowMissingByKey in value) {
      pushReel(value[allowMissingByKey], true);
    }
    for (const entry of Object.values(value)) {
      pushReel(entry, false);
    }
  }

  function collectFromXdtFeed(node: JsonRecord, allowMissingById?: string) {
    const xdtFeed = node.xdt_api__v1__feed__reels_media;
    if (isRecord(xdtFeed)) {
      collectFromReelsMediaField(xdtFeed.reels_media, allowMissingById);
      collectFromReelsMap(xdtFeed.reels, allowMissingById);
    }
    const xdtConn = node.xdt_api__v1__feed__reels_media__connection;
    if (isRecord(xdtConn)) {
      for (const edge of toRecordArray(xdtConn.edges)) {
        pushReel(edge.node, false);
      }
    }
  }

  return {
    results,
    collectFromReelsMediaField,
    collectFromReelsMap,
    collectFromXdtFeed,
  };
}

function extractStoryReelsFromApiPayload(
  payload: unknown,
  username: string,
  userId: string
): ExtractedStoryReel[] {
  if (!isRecord(payload)) return [];
  const collector = createReelCollector(username);
  collector.collectFromReelsMap(payload.reels, userId);
  collector.collectFromReelsMediaField(payload.reels_media, userId);
  collector.collectFromXdtFeed(payload, userId);
  if (isRecord(payload.data)) {
    collector.collectFromXdtFeed(payload.data, userId);
    collector.collectFromReelsMediaField(payload.data.reels_media, userId);
    collector.collectFromReelsMap(payload.data.reels, userId);
  }
  return collector.results;
}

export function extractStoryReelsFromScriptJson(
  root: unknown,
  username: string
): ExtractedStoryReel[] {
  const collector = createReelCollector(username);
  const visited = new WeakSet<object>();
  let visitedCount = 0;

  function search(node: unknown, depth: number) {
    if (depth > MAX_SEARCH_DEPTH || visitedCount >= MAX_VISITED_NODES) return;
    if (typeof node !== "object" || node === null || visited.has(node)) return;
    visited.add(node);
    visitedCount += 1;

    if (Array.isArray(node)) {
      for (const item of node) {
        search(item, depth + 1);
      }
      return;
    }

    const record = node as JsonRecord;
    collector.collectFromXdtFeed(record);
    collector.collectFromReelsMediaField(record.reels_media);
    collector.collectFromReelsMap(record.reels);

    for (const value of Object.values(record)) {
      search(value, depth + 1);
    }
  }

  search(root, 0);
  return collector.results;
}

function itemMediaUrls(candidate: JsonRecord): string[] {
  return [
    ...extractImageCandidates(candidate).map((c) => c.url),
    ...extractVideoVersions(candidate).map((v) => v.url),
  ];
}

function itemMatchesMediaUrls(candidate: JsonRecord, mediaUrls: string[]): boolean {
  const wantedNames = new Set(
    mediaUrls.map(mediaFileName).filter((v): v is string => v !== null)
  );
  const wantedStems = new Set(
    mediaUrls.map(mediaFileStem).filter((v): v is string => v !== null)
  );
  return itemMediaUrls(candidate).some((url) => {
    const name = mediaFileName(url);
    const stem = mediaFileStem(url);
    return (name !== null && wantedNames.has(name)) || (stem !== null && wantedStems.has(stem));
  });
}

function narrowByTakenAt(candidates: JsonRecord[], timestamps: number[]): JsonRecord[] {
  if (timestamps.length === 0) return candidates;
  const tsSet = new Set(timestamps);
  const exact = candidates.filter((candidate) => {
    const takenAt = asNumber(candidate.taken_at) ?? asNumber(candidate.taken_at_timestamp);
    return takenAt !== null && tsSet.has(takenAt);
  });
  if (exact.length > 0) return exact;

  return candidates.filter((candidate) => {
    const takenAt = asNumber(candidate.taken_at) ?? asNumber(candidate.taken_at_timestamp);
    return (
      takenAt !== null &&
      timestamps.some((ts) => Math.abs(takenAt - ts) <= STORY_TIME_TOLERANCE_SEC)
    );
  });
}

function selectActiveStoryItem(
  items: JsonRecord[],
  hints: Required<VisibleStoryHints>,
  opts: { strictSingleItem?: boolean } = {}
): JsonRecord | null {
  if (items.length === 0) return null;

  if (items.length === 1) {
    const single = items[0];
    if (opts.strictSingleItem) {
      if (hints.takenAtTimestamps.length > 0) {
        const takenAt = asNumber(single.taken_at) ?? asNumber(single.taken_at_timestamp);
        if (
          takenAt !== null &&
          hints.takenAtTimestamps.some((ts) => Math.abs(takenAt - ts) <= STALE_SINGLE_STORY_DIFF_SEC)
        ) {
          return single;
        }
        return null;
      }
      if (hints.mediaUrls.length > 0 && itemMatchesMediaUrls(single, hints.mediaUrls)) {
        return single;
      }
      return null;
    }
    return single;
  }

  const wantedNames = new Set(
    hints.mediaUrls.map(mediaFileName).filter((v): v is string => v !== null)
  );
  if (wantedNames.size > 0) {
    const matches = items.filter((candidate) =>
      itemMediaUrls(candidate).some((url) => {
        const name = mediaFileName(url);
        return name !== null && wantedNames.has(name);
      })
    );
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      const narrowed = narrowByTakenAt(matches, hints.takenAtTimestamps);
      if (narrowed.length === 1) return narrowed[0];
    }
  }

  const wantedStems = new Set(
    hints.mediaUrls.map(mediaFileStem).filter((v): v is string => v !== null)
  );
  if (wantedStems.size > 0) {
    const matches = items.filter((candidate) =>
      itemMediaUrls(candidate).some((url) => {
        const stem = mediaFileStem(url);
        return stem !== null && wantedStems.has(stem);
      })
    );
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      const narrowed = narrowByTakenAt(matches, hints.takenAtTimestamps);
      if (narrowed.length === 1) return narrowed[0];
    }
  }

  if (hints.takenAtTimestamps.length > 0) {
    const narrowed = narrowByTakenAt(items, hints.takenAtTimestamps);
    if (narrowed.length === 1) return narrowed[0];
  }

  return null;
}

function enrichStoryItem(
  item: JsonRecord,
  reelUser: JsonRecord | null,
  username: string
): { enriched: JsonRecord; numericPk: string | null } {
  const rawCode = asString(item.code) ?? asString(item.shortcode);
  const decodeCode =
    rawCode && rawCode.length >= EXTENDED_SHORTCODE_MIN_LEN
      ? rawCode.slice(0, SHORTCODE_PREFIX_LEN)
      : rawCode;
  const numericPk =
    extractNumericMediaId(asString(item.pk)) ??
    extractNumericMediaId(asString(item.id)) ??
    shortcodeToMediaId(decodeCode);

  const mergedUser: JsonRecord = {};
  for (const source of [
    reelUser,
    isRecord(item.owner) ? item.owner : null,
    isRecord(item.user) ? item.user : null,
  ]) {
    if (!source) continue;
    for (const [key, value] of Object.entries(source)) {
      if (value !== null && value !== undefined && value !== "") {
        mergedUser[key] = value;
      }
    }
  }
  if (!asString(mergedUser.username)) {
    mergedUser.username = username;
  }

  const enriched: JsonRecord = {
    ...item,
    user: mergedUser,
    product_type: asString(item.product_type) ?? "story",
  };
  if (numericPk && extractNumericMediaId(asString(item.pk)) === null) {
    enriched.pk = numericPk;
  }
  return { enriched, numericPk };
}

function isUsableStoryMetadata(metadata: InstagramPostMetadata): boolean {
  if (extractNumericMediaId(metadata.pk) === null) return false;
  if (metadata.productType !== "story") return false;
  if (!metadata.owner?.username) return false;
  if (metadata.mediaType !== "image" && metadata.mediaType !== "video") return false;
  if (metadata.media.length !== 1) return false;
  const asset = metadata.media[0];
  if (asset?.mediaType !== metadata.mediaType) return false;
  if (metadata.mediaType === "image") return Boolean(asset.imageUrl);
  return Boolean(asset.videoUrl);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findStoryReelsInJsonTexts(
  texts: string[],
  username: string,
  usernameRe: RegExp
): ExtractedStoryReel[] {
  const reels: ExtractedStoryReel[] = [];
  for (const text of texts) {
    if (!usernameRe.test(text) || (!text.includes("reels_media") && !text.includes("reels"))) {
      continue;
    }
    try {
      const parsed = JSON.parse(text);
      reels.push(...extractStoryReelsFromScriptJson(parsed, username));
    } catch {
      // Ignore malformed script blocks and keep scanning.
    }
  }
  return reels;
}

function parseRetryAfterSeconds(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Fetches a story's metadata. With a media id in the URL it reads that media
 * directly. Without one, it loads the user's active stories (falling back to
 * embedded page/HTML JSON) and selects the single story or the one matching
 * the visible media URLs and timestamps on screen.
 */
export async function fetchInstagramStoryMetadata(
  rawUrl: string,
  deps: FetchMetadataDeps = {},
  visibleMedia: string[] | VisibleStoryHints = []
): Promise<InstagramMetadataFetchResult> {
  const story = parseInstagramStoryUrl(rawUrl);
  if (!story) {
    return { ok: false, error: "Invalid Instagram story URL.", attempts: [] };
  }

  const hints: Required<VisibleStoryHints> = Array.isArray(visibleMedia)
    ? { mediaUrls: visibleMedia, takenAtTimestamps: [] }
    : {
        mediaUrls: visibleMedia.mediaUrls ?? [],
        takenAtTimestamps: visibleMedia.takenAtTimestamps ?? [],
      };

  const fetchFn = deps.fetchFn ?? fetch;
  const origin =
    deps.origin && ALLOWED_INSTAGRAM_ORIGINS.has(deps.origin) ? deps.origin : DEFAULT_IG_ORIGIN;
  const headers = buildInstagramHeaders(deps.cookie ?? "", deps.doc);
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const rateLimit: { hit: boolean; retryAfterSeconds?: number } = { hit: false };
  const recordRateLimit = (res: Response) => {
    if (res.status !== 429) return;
    rateLimit.hit = true;
    const retryAfter = parseRetryAfterSeconds(res.headers.get("retry-after"));
    if (retryAfter !== undefined) {
      rateLimit.retryAfterSeconds = retryAfter;
    }
  };
  const rateLimitProps = () =>
    rateLimit.hit
      ? {
          code: "RATE_LIMITED" as const,
          ...(rateLimit.retryAfterSeconds !== undefined
            ? { retryAfterSeconds: rateLimit.retryAfterSeconds }
            : {}),
        }
      : {};

  const getJson = async (path: string): Promise<unknown> => {
    const res = await fetchFn(`${origin}${path}`, {
      method: "GET",
      credentials: "include",
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      recordRateLimit(res);
      throw new Error(`HTTP ${res.status}`);
    }
    return parseInstagramJson(await res.text());
  };

  if (story.mediaId) {
    let reason = "Response contained no media item";
    try {
      const payload = await getJson(`/api/v1/media/${story.mediaId}/info/`);
      const item = isRecord(payload) ? toRecordArray(payload.items)[0] : undefined;
      if (item) {
        const { enriched } = enrichStoryItem(item, null, story.username);
        return {
          ok: true,
          metadata: normalizeInstagramMediaItem(enriched, {
            url: story.url,
            source: "api_v1_media_info",
          }),
        };
      }
    } catch (error) {
      reason = error instanceof Error ? error.message : "Request failed";
    }
    return {
      ok: false,
      ...rateLimitProps(),
      error: "Could not fetch story metadata. The story may have expired or be unavailable.",
      attempts: [{ strategy: "api_v1_media_info", reason }],
    };
  }

  const finalizeReelItem = async (
    item: JsonRecord,
    reelUser: JsonRecord | null,
    source: InstagramMetadataSource
  ): Promise<Extract<InstagramMetadataFetchResult, { ok: true }> | null> => {
    const { enriched, numericPk } = enrichStoryItem(item, reelUser, story.username);
    const itemUrl = numericPk
      ? `https://www.instagram.com/stories/${story.username}/${numericPk}/`
      : story.url;
    const metadata = normalizeInstagramMediaItem(enriched, { url: itemUrl, source });
    if (isUsableStoryMetadata(metadata)) {
      return { ok: true, metadata };
    }

    if (numericPk && !rateLimit.hit) {
      try {
        const payload = await getJson(`/api/v1/media/${numericPk}/info/`);
        const upgraded = isRecord(payload) ? toRecordArray(payload.items)[0] : undefined;
        if (upgraded) {
          const { enriched: upgradedEnriched } = enrichStoryItem(
            upgraded,
            reelUser,
            story.username
          );
          const upgradedMeta = normalizeInstagramMediaItem(upgradedEnriched, {
            url: itemUrl,
            source: "api_v1_media_info",
          });
          if (isUsableStoryMetadata(upgradedMeta)) {
            return { ok: true, metadata: upgradedMeta };
          }
        }
      } catch {
        // Ignore upgrade failure and let caller fall back or report failure.
      }
    }
    return null;
  };

  const attempts: MetadataAttempt[] = [];
  let hadAmbiguousMultiStory = false;
  let stopAfterLiveAmbiguity = false;

  // Strategy 1: REST profile lookup + reels_media tray.
  try {
    const profile = await getJson(
      `/api/v1/users/web_profile_info/?username=${encodeURIComponent(story.username)}`
    );
    const userObj =
      isRecord(profile) && isRecord(profile.data) && isRecord(profile.data.user)
        ? profile.data.user
        : null;
    const userId = userObj ? (asString(userObj.id) ?? asString(userObj.pk)) : null;
    if (!userId) throw new Error("Could not resolve user id");

    const reelsPayload = await getJson(
      `/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(userId)}`
    );
    const reels = extractStoryReelsFromApiPayload(reelsPayload, story.username, userId);

    let hadMulti = false;
    for (const reel of reels) {
      if (reel.items.length > 1) hadMulti = true;
      const matched = selectActiveStoryItem(reel.items, hints);
      if (!matched) continue;
      const finalized = await finalizeReelItem(matched, reel.user, "api_v1_reels_media");
      if (finalized) return finalized;
    }

    if (hadMulti) {
      hadAmbiguousMultiStory = true;
      stopAfterLiveAmbiguity = true;
      attempts.push({
        strategy: "api_v1_reels_media",
        reason: "No active story matches the media on screen",
      });
    } else {
      attempts.push({
        strategy: "api_v1_reels_media",
        reason:
          reels.length === 0 ? "Response contained no story items" : "Story metadata incomplete",
      });
    }
  } catch (error) {
    attempts.push({
      strategy: "api_v1_reels_media",
      reason: error instanceof Error ? error.message : "Request failed",
    });
  }

  const usernameRe = new RegExp(escapeRegExp(story.username), "i");

  // Strategy 2: embedded JSON script tags already in the document (unless live API saw >1 story).
  if (!stopAfterLiveAmbiguity && deps.doc) {
    try {
      const scriptTexts: string[] = [];
      for (const el of deps.doc.querySelectorAll('script[type="application/json"]')) {
        if (el.textContent) {
          scriptTexts.push(el.textContent);
        }
      }
      const reels = findStoryReelsInJsonTexts(scriptTexts, story.username, usernameRe);
      for (const reel of reels) {
        const matched = selectActiveStoryItem(reel.items, hints, { strictSingleItem: true });
        if (!matched) continue;
        const finalized = await finalizeReelItem(matched, reel.user, "document_script_json");
        if (finalized) return finalized;
      }
      attempts.push({
        strategy: "document_script_json",
        reason: "No matching story payload found in page scripts",
      });
    } catch (error) {
      attempts.push({
        strategy: "document_script_json",
        reason: error instanceof Error ? error.message : "DOM script inspection failed",
      });
    }
  }

  // Strategy 3: fetch story HTML SSR page and parse embedded JSON scripts.
  if (!stopAfterLiveAmbiguity && !rateLimit.hit) {
    try {
      const res = await fetchFn(`${origin}/stories/${encodeURIComponent(story.username)}/`, {
        method: "GET",
        credentials: "include",
        headers: {
          Accept: "text/html,application/xhtml+xml",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) {
        const html = await res.text();
        const scriptTexts = extractScriptsFromHtml(html);
        const reels = findStoryReelsInJsonTexts(scriptTexts, story.username, usernameRe);
        for (const reel of reels) {
          if (reel.items.length > 1) hadAmbiguousMultiStory = true;
          const matched = selectActiveStoryItem(reel.items, hints);
          if (!matched) continue;
          const finalized = await finalizeReelItem(matched, reel.user, "html_ssr_json");
          if (finalized) return finalized;
        }
        attempts.push({
          strategy: "html_ssr_json",
          status: res.status,
          reason: "No matching story payload found in HTML response",
        });
      } else {
        recordRateLimit(res);
        attempts.push({
          strategy: "html_ssr_json",
          status: res.status,
          reason: `HTTP ${res.status}`,
        });
      }
    } catch (error) {
      attempts.push({
        strategy: "html_ssr_json",
        reason: error instanceof Error ? error.message : "Request failed",
      });
    }
  }

  return {
    ok: false,
    ...rateLimitProps(),
    error: hadAmbiguousMultiStory
      ? "Could not tell which story is showing. Try again or go to the next story."
      : "Could not fetch story metadata. The story may have expired or be unavailable.",
    attempts,
  };
}
