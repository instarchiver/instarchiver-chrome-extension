export const DEFAULT_AUTO_ARCHIVE_STORIES = true;

export function normalizeAutoArchiveStories(value: unknown): boolean {
  return typeof value === "boolean" ? value : DEFAULT_AUTO_ARCHIVE_STORIES;
}
