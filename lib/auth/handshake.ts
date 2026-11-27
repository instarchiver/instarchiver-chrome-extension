import type { PendingAuth } from "./types";

export const AUTH_PENDING_TTL_MS = 10 * 60_000;
export const EXTENSION_AUTH_PATH = "/extensions/chrome/auth";

export interface ValidateAuthCallbackInput {
  pending: PendingAuth | null;
  state: unknown;
  senderId: string | undefined;
  runtimeId: string;
  senderTabId: number | undefined;
  senderFrameId: number | undefined;
  senderUrl: string | undefined;
  expectedOrigin: string;
  now?: number;
  ttlMs?: number;
}

export type HandshakeValidationResult =
  | { valid: true }
  | { valid: false; reason: "EXPIRED" | "INVALID" };

/** Validate that a token handoff message came from the pending extension-auth tab. */
export function validateAuthCallback({
  pending,
  state,
  senderId,
  runtimeId,
  senderTabId,
  senderFrameId,
  senderUrl,
  expectedOrigin,
  now = Date.now(),
  ttlMs = AUTH_PENDING_TTL_MS,
}: ValidateAuthCallbackInput): HandshakeValidationResult {
  if (senderId !== runtimeId || senderFrameId !== 0) {
    return { valid: false, reason: "INVALID" };
  }
  if (!pending) {
    return { valid: false, reason: "EXPIRED" };
  }
  if (now - pending.createdAt > ttlMs) {
    return { valid: false, reason: "EXPIRED" };
  }
  if (typeof state !== "string" || !state || state !== pending.state) {
    return { valid: false, reason: "INVALID" };
  }
  if (typeof senderTabId !== "number" || senderTabId !== pending.tabId) {
    return { valid: false, reason: "INVALID" };
  }
  if (typeof senderUrl !== "string") {
    return { valid: false, reason: "INVALID" };
  }

  try {
    const parsed = new URL(senderUrl);
    if (parsed.origin !== expectedOrigin || parsed.pathname !== EXTENSION_AUTH_PATH) {
      return { valid: false, reason: "INVALID" };
    }
  } catch {
    return { valid: false, reason: "INVALID" };
  }

  return { valid: true };
}
