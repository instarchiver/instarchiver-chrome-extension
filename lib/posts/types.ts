export type PostArchiveMessage = {
  type: "POST_ARCHIVE";
  url: unknown;
  raw?: unknown;
};

export type StoryArchiveMessage = {
  type: "STORY_ARCHIVE";
  raw: unknown;
};

export type ArchivePostErrorCode =
  | "SESSION_EXPIRED"
  | "INVALID_URL"
  | "RATE_LIMITED";

export type ArchivePostResponse =
  | { ok: true }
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

export function isStoryArchiveMessage(value: unknown): value is StoryArchiveMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "STORY_ARCHIVE"
  );
}
