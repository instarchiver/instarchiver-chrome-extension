import { describe, expect, it, vi } from "vitest";
import {
  ApiError,
  AuthExpiredError,
  buildApiUrl,
  createApiClient,
  refreshAccessToken,
} from "@/lib/api/client";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("buildApiUrl", () => {
  it("normalizes trailing slashes", () => {
    expect(buildApiUrl("/authentication/me/", "http://localhost:8000/")).toBe(
      "http://localhost:8000/authentication/me/"
    );
    expect(buildApiUrl("/authentication/me/", "https://api.instarchiver.net")).toBe(
      "https://api.instarchiver.net/authentication/me/"
    );
  });
});

describe("refreshAccessToken", () => {
  it("returns tokens on 200 JSON and omits credentials", async () => {
    const fetchFn = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.credentials).toBe("omit");
      return jsonResponse({ access: "new-access", refresh: "new-refresh" });
    }) as unknown as typeof fetch;

    const tokens = await refreshAccessToken("old-refresh", {
      baseUrl: "https://api.instarchiver.net",
      fetchFn,
    });
    expect(tokens).toEqual({ access: "new-access", refresh: "new-refresh" });
  });

  it("throws AuthExpiredError on 400 or 401", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({ error: "Invalid refresh token" }, 400)
    ) as unknown as typeof fetch;

    await expect(
      refreshAccessToken("bad-refresh", {
        baseUrl: "https://api.instarchiver.net",
        fetchFn,
      })
    ).rejects.toBeInstanceOf(AuthExpiredError);
  });

  it("throws ApiError on non-JSON 502 HTML", async () => {
    const fetchFn = vi.fn(async () => new Response("<html>Bad Gateway</html>", { status: 502 })) as unknown as typeof fetch;

    await expect(
      refreshAccessToken("refresh-1", {
        baseUrl: "https://api.instarchiver.net",
        fetchFn,
      })
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe("createApiClient", () => {
  it("retries once after refreshing on 401 and DRF 403 auth codes", async () => {
    for (const status of [401, 403] as const) {
      let attempt = 0;
      const fetchFn = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        attempt += 1;
        const headers = new Headers(init?.headers);
        if (attempt === 1) {
          expect(headers.get("Authorization")).toBe("Bearer stale-access");
          return jsonResponse({ code: "token_not_valid" }, status);
        }
        expect(headers.get("Authorization")).toBe("Bearer fresh-access");
        return jsonResponse({ id: 1 });
      }) as unknown as typeof fetch;

      const refreshSession = vi.fn(async () => ({
        access: "fresh-access",
        refresh: "fresh-refresh",
      }));
      const onAuthExpired = vi.fn(async () => {});

      const client = createApiClient({
        baseUrl: "https://api.instarchiver.net",
        fetchFn,
        getAccessToken: async () => "stale-access",
        refreshSession,
        onAuthExpired,
      });

      await expect(client.fetchJson("/authentication/me/")).resolves.toEqual({ id: 1 });
      expect(refreshSession).toHaveBeenCalledTimes(1);
      expect(onAuthExpired).not.toHaveBeenCalled();
    }
  });

  it("does not refresh on non-auth 403", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({ detail: "Permission denied" }, 403)
    ) as unknown as typeof fetch;
    const refreshSession = vi.fn();
    const onAuthExpired = vi.fn();

    const client = createApiClient({
      baseUrl: "https://api.instarchiver.net",
      fetchFn,
      getAccessToken: async () => "valid-access",
      refreshSession,
      onAuthExpired,
    });

    await expect(client.fetchJson("/authentication/me/")).rejects.toBeInstanceOf(ApiError);
    expect(refreshSession).not.toHaveBeenCalled();
    expect(onAuthExpired).not.toHaveBeenCalled();
  });

  it("clears session immediately on user_inactive or user_not_found 403", async () => {
    for (const code of ["user_inactive", "user_not_found"]) {
      const fetchFn = vi.fn(async () =>
        jsonResponse({ code, detail: "User disabled" }, 403)
      ) as unknown as typeof fetch;
      const refreshSession = vi.fn();
      const onAuthExpired = vi.fn(async () => {});

      const client = createApiClient({
        baseUrl: "https://api.instarchiver.net",
        fetchFn,
        getAccessToken: async () => "valid-access",
        refreshSession,
        onAuthExpired,
      });

      await expect(client.fetchJson("/authentication/me/")).rejects.toBeInstanceOf(
        AuthExpiredError
      );
      expect(refreshSession).not.toHaveBeenCalled();
      expect(onAuthExpired).toHaveBeenCalledTimes(1);
    }
  });

  it("preserves session when refresh fails with a transient error", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({ code: "token_not_valid" }, 401)
    ) as unknown as typeof fetch;
    const onAuthExpired = vi.fn(async () => {});

    const client = createApiClient({
      baseUrl: "https://api.instarchiver.net",
      fetchFn,
      getAccessToken: async () => "stale-access",
      refreshSession: async () => {
        throw new TypeError("NetworkError");
      },
      onAuthExpired,
    });

    await expect(client.fetchJson("/authentication/me/")).rejects.toBeInstanceOf(TypeError);
    expect(onAuthExpired).not.toHaveBeenCalled();
  });

  it("returns HTTP status via fetchJsonWithStatus, captures Retry-After, and passes epoch on retry", async () => {
    let attempt = 0;
    const signals: AbortSignal[] = [];
    const fetchFn = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      attempt += 1;
      if (init?.signal) signals.push(init.signal);
      if (attempt === 1) {
        return jsonResponse({ code: "token_not_valid" }, 401);
      }
      return jsonResponse({ id: "999" }, 201);
    }) as unknown as typeof fetch;

    const refreshSession = vi.fn(async (epoch?: number) => {
      expect(epoch).toBe(4);
      return { access: "fresh", refresh: "fresh-r" };
    });

    const client = createApiClient({
      baseUrl: "https://api.instarchiver.net",
      fetchFn,
      getEpoch: () => 4,
      getAccessToken: async () => "stale",
      refreshSession,
      onAuthExpired: async () => {},
    });

    const result = await client.fetchJsonWithStatus<{ id: string }>("/instagram/posts/", {
      method: "POST",
      timeoutMs: 65_000,
    });
    expect(result).toEqual({ status: 201, data: { id: "999" } });
    expect(signals).toHaveLength(2);
    expect(signals[0]).not.toBe(signals[1]);

    const throttledFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ detail: "Slow down" }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "45" },
        })
    ) as unknown as typeof fetch;

    const throttledClient = createApiClient({
      baseUrl: "https://api.instarchiver.net",
      fetchFn: throttledFetch,
      getAccessToken: async () => "valid",
      refreshSession: async () => ({ access: "a", refresh: "r" }),
      onAuthExpired: async () => {},
    });

    await expect(throttledClient.fetchJson("/instagram/posts/")).rejects.toMatchObject({
      status: 429,
      retryAfter: "45",
    });
  });
});
