export type PostArchiveMessage = {
  type: "POST_ARCHIVE";
  url: unknown;
  raw?: unknown;
};

export interface ArchivedPostSummary {
  id: string;
  username: string;
  postUrl: string;
}

export type ArchivePostErrorCode =
  | "SESSION_EXPIRED"
  | "INVALID_URL"
  | "RATE_LIMITED";

export type ArchivePostResponse =
  | { ok: true; created: boolean; post: ArchivedPostSummary }
  | {
      ok: false;
      code?: ArchivePostErrorCode;
      retryAfterSeconds?: number;
      error: string;
    };

export function isPostArchiveMessage(value: unknown): value is PostArchiveMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "POST_ARCHIVE"
  );
}
