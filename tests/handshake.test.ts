import { describe, expect, it } from "vitest";
import {
  AUTH_PENDING_TTL_MS,
  validateAuthCallback,
} from "@/lib/auth/handshake";

const BASE_INPUT = {
  pending: {
    state: "state-123",
    tabId: 42,
    createdAt: 1_000_000,
  },
  state: "state-123",
  senderId: "ext-id",
  runtimeId: "ext-id",
  senderTabId: 42,
  senderFrameId: 0,
  senderUrl: "https://instarchiver.net/extensions/chrome/auth",
  expectedOrigin: "https://instarchiver.net",
  now: 1_000_000 + 5_000,
};

describe("validateAuthCallback", () => {
  it("accepts a matching pending handoff within TTL", () => {
    expect(validateAuthCallback(BASE_INPUT)).toEqual({ valid: true });
  });

  it("rejects missing pending state as EXPIRED", () => {
    expect(validateAuthCallback({ ...BASE_INPUT, pending: null })).toEqual({
      valid: false,
      reason: "EXPIRED",
    });
  });

  it("rejects expired pending state", () => {
    expect(
      validateAuthCallback({
        ...BASE_INPUT,
        now: BASE_INPUT.pending.createdAt + AUTH_PENDING_TTL_MS + 1,
      })
    ).toEqual({
      valid: false,
      reason: "EXPIRED",
    });
  });

  it("rejects mismatched state, tabId, frameId, or runtimeId", () => {
    expect(validateAuthCallback({ ...BASE_INPUT, state: "other" })).toEqual({
      valid: false,
      reason: "INVALID",
    });
    expect(validateAuthCallback({ ...BASE_INPUT, senderTabId: 99 })).toEqual({
      valid: false,
      reason: "INVALID",
    });
    expect(validateAuthCallback({ ...BASE_INPUT, senderFrameId: 1 })).toEqual({
      valid: false,
      reason: "INVALID",
    });
    expect(validateAuthCallback({ ...BASE_INPUT, senderId: "other-ext" })).toEqual({
      valid: false,
      reason: "INVALID",
    });
  });

  it("rejects unexpected origin or non-exact pathname", () => {
    expect(
      validateAuthCallback({
        ...BASE_INPUT,
        senderUrl: "https://evil.example/extensions/chrome/auth",
      })
    ).toEqual({
      valid: false,
      reason: "INVALID",
    });
    expect(
      validateAuthCallback({
        ...BASE_INPUT,
        senderUrl: "https://instarchiver.net/extensions/chrome/auth-other",
      })
    ).toEqual({
      valid: false,
      reason: "INVALID",
    });
  });
});
