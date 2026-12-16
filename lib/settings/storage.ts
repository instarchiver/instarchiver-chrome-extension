import { storage } from "wxt/utils/storage";
import { DEFAULT_AUTO_ARCHIVE_STORIES } from "./auto-archive";

export const autoArchiveStoriesStorage = storage.defineItem<boolean>(
  "local:settings.autoArchiveStories",
  { fallback: DEFAULT_AUTO_ARCHIVE_STORIES }
);
