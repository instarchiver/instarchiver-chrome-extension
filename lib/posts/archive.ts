import { ApiError, AuthExpiredError, type createApiClient } from "../api/client";
import { isAllowedInstagramOrigin } from "../instagram/url";
import type { ArchivePostResponse, ArchivedPostSummary } from "./types";

export const POST_ARCHIVE_TIMEOUT_MS = 65_000;

const SAFE_POST_ID_RE = /^[A-Za-z0-9_-]{1,50}$/;

export interface ArchiveSender {
  id?: string;
  tab?: { id?: number };
  frameId?: number;
  url?: string;
}

export function isAuthorizedArchiveSender(
  sender: ArchiveSender,
  runtimeId: string
): boolean {
  if (sender.id !== runtimeId) return false;
  if (!sender.tab) return true;
  return sender.frameId === 0 && isAllowedInstagramOrigin(sender.url);
}

interface RawPostResponse {
  id?: unknown;
  user?: {
    username?: unknown;
  } | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function extractDetail(body: unknown): string | undefined {
  if (!isRecord(body)) return undefined;
  return typeof body.detail === "string" && body.detail.trim()
    ? body.detail.trim()
    : undefined;
}

function extractFieldError(body: unknown, field: string): string | undefined {
  if (!isRecord(body)) return undefined;
  const value = body[field];
  if (Array.isArray(value) && typeof value[0] === "string" && value[0].trim()) {
    return value[0].trim();
  }
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function parseRetryAfterSeconds(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export async function archivePostRequest(
  apiClient: ReturnType<typeof createApiClient>,
  canonicalUrl: string,
  siteUrl: string,
  signal?: AbortSignal
): Promise<{ created: boolean; post: ArchivedPostSummary }> {
  const { status, data } = await apiClient.fetchJsonWithStatus<RawPostResponse>(
    "/instagram/posts/",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: canonicalUrl }),
      timeoutMs: POST_ARCHIVE_TIMEOUT_MS,
      signal,
    }
  );

  const rawId = typeof data?.id === "string" ? data.id.trim() : "";
  if (!SAFE_POST_ID_RE.test(rawId)) {
    throw new ApiError(status, "/instagram/posts/", data);
  }

  const rawUsername =
    isRecord(data.user) && typeof data.user.username === "string"
      ? data.user.username.trim()
      : "";
  const normalizedSiteUrl = siteUrl.replace(/\/+$/, "");

  return {
    created: status === 201,
    post: {
      id: rawId,
      username: rawUsername,
      postUrl: `${normalizedSiteUrl}/posts/${encodeURIComponent(rawId)}`,
    },
  };
}

export function mapArchiveError(error: unknown): Exclude<ArchivePostResponse, { ok: true }> {
  if (error instanceof AuthExpiredError) {
    return {
      ok: false,
      code: "SESSION_EXPIRED",
      error: "Your session expired. Please sign in again.",
    };
  }

  if (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return {
      ok: false,
      error: "Request timed out. The post may still finish archiving in the background.",
    };
  }

  if (error instanceof ApiError) {
    const detail = extractDetail(error.body);

    if (error.status === 400) {
      return {
        ok: false,
        code: "INVALID_URL",
        error: detail ?? extractFieldError(error.body, "url") ?? "Enter a valid Instagram post or reel URL.",
      };
    }

    if (error.status === 403) {
      return {
        ok: false,
        code: "SESSION_EXPIRED",
        error: "Please sign in with Instarchiver first.",
      };
    }

    if (error.status === 404) {
      return {
        ok: false,
        error: detail ?? "Instagram post was not found or is private.",
      };
    }

    if (error.status === 429) {
      const retryAfterSeconds = parseRetryAfterSeconds(error.retryAfter);
      const fallback = retryAfterSeconds
        ? `Too many requests. Please wait ${retryAfterSeconds}s and try again.`
        : "Daily archive limit or rate limit reached. Please try again later.";
      return {
        ok: false,
        code: "RATE_LIMITED",
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        error: detail ?? fallback,
      };
    }

    if (error.status === 503) {
      return {
        ok: false,
        error: detail ?? "Post archiving service is currently unavailable.",
      };
    }

    if (error.status === 504) {
      return {
        ok: false,
        error: detail ?? "Instagram took too long to respond. Please try again.",
      };
    }

    if (error.status >= 500) {
      return {
        ok: false,
        error: detail ?? "Could not fetch this post right now. Please try again.",
      };
    }

    return {
      ok: false,
      error: detail ?? "Could not archive this post.",
    };
  }

  if (error instanceof TypeError) {
    return {
      ok: false,
      error: "Could not reach Instarchiver. Check your connection and try again.",
    };
  }

  return {
    ok: false,
    error: "Unexpected error while archiving post.",
  };
}
