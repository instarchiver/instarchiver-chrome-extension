export interface AuthTokens {
  access: string;
  refresh: string;
}

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  name: string;
  photo_url: string;
}

export interface AuthSession {
  tokens: AuthTokens;
  user: AuthUser;
}

export interface AuthStatus {
  authenticated: boolean;
  userId: number | null;
}

export interface PendingAuth {
  state: string;
  tabId: number;
  createdAt: number;
}

export type AuthMessage =
  | { type: "AUTH_START_LOGIN" }
  | { type: "AUTH_CALLBACK"; state: unknown; tokens: unknown }
  | { type: "AUTH_SYNC_ME" }
  | { type: "AUTH_GET_STATUS" }
  | { type: "AUTH_LOGOUT" };

export interface StartLoginResponse {
  ok: boolean;
  error?: string;
}

export interface AuthCallbackResponse {
  ok: boolean;
  code?: "SESSION_EXPIRED";
  error?: string;
}

export interface SyncMeResponse {
  ok: boolean;
  user: AuthUser | null;
  expired: boolean;
  error?: string;
}

export interface LogoutResponse {
  ok: boolean;
}

const AUTH_MESSAGE_TYPES = new Set([
  "AUTH_START_LOGIN",
  "AUTH_CALLBACK",
  "AUTH_SYNC_ME",
  "AUTH_GET_STATUS",
  "AUTH_LOGOUT",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isAuthTokens(value: unknown): value is AuthTokens {
  if (!isRecord(value)) return false;
  return (
    typeof value.access === "string" &&
    value.access.length > 0 &&
    typeof value.refresh === "string" &&
    value.refresh.length > 0
  );
}

export function isAuthUser(value: unknown): value is AuthUser {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "number" &&
    typeof value.username === "string" &&
    typeof value.email === "string" &&
    typeof value.name === "string" &&
    (typeof value.photo_url === "string" || value.photo_url === null)
  );
}

export function normalizeAuthUser(user: AuthUser): AuthUser {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    name: user.name,
    photo_url: user.photo_url ?? "",
  };
}

export function isAuthMessage(value: unknown): value is AuthMessage {
  return isRecord(value) && typeof value.type === "string" && AUTH_MESSAGE_TYPES.has(value.type);
}
