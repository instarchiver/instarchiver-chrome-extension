import { storage } from "wxt/utils/storage";
import type { AuthSession, PendingAuth } from "./types";

export const authSessionStorage = storage.defineItem<AuthSession | null>(
  "local:auth.session",
  { fallback: null }
);

export const pendingAuthStorage = storage.defineItem<PendingAuth | null>(
  "session:auth.pending",
  { fallback: null }
);
