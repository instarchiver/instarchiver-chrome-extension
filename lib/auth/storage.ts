import { storage } from "wxt/utils/storage";
import type { AuthSession, AuthStatus, PendingAuth } from "./types";

export const authSessionStorage = storage.defineItem<AuthSession | null>(
  "local:auth.session",
  { fallback: null }
);

export const authStatusStorage = storage.defineItem<AuthStatus>(
  "local:auth.status",
  { fallback: { authenticated: false, userId: null } }
);

export const pendingAuthStorage = storage.defineItem<PendingAuth | null>(
  "session:auth.pending",
  { fallback: null }
);
