import { afterEach, describe, expect, it, vi } from "vitest";
import {
  detectIgAppId,
  extractMediaFromScriptJson,
  extractScriptsFromHtml,
  extractStoryReelsFromScriptJson,
  fetchInstagramPostMetadata,
  fetchInstagramStoryMetadata,
  getCookieValue,
  parseInstagramJson,
} from "@/lib/instagram/metadata";
import { extractInstagramShortcode, shortcodeToMediaId } from "@/lib/instagram/url";

function makeResponse(
  body: string,
  {
    status = 200,
    url = "",
    headers = {},
  }: { status?: number; url?: string; headers?: Record<string, string> } = {}
) {
  const res = new Response(body, { status, headers });
  if (url) {
    Object.defineProperty(res, "url", { value: url });
  }
  return res;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("metadata helper utilities", () => {
  it("extracts cookie values safely and detects IG App ID from scripts", () => {
    expect(getCookieValue("sessionid=secret_sess; csrftoken=csrf%2Dtoken%3D1; ds_user_id=9", "csrftoken")).toBe(
      "csrf-token=1"
    );
    expect(getCookieValue("csrftoken=raw%ZZ; other=1", "csrftoken")).toBe("raw%ZZ");
    expect(getCookieValue("sessionid=abc", "csrftoken")).toBeNull();

    const doc = {
      querySelectorAll: () =>
        [
          { textContent: '{"foo":"bar"}' },
          { textContent: '{"X-IG-App-ID":"1217981644879628"}' },
        ] as unknown as NodeListOf<Element>,
    };
    expect(detectIgAppId(doc)).toBe("1217981644879628");
    expect(detectIgAppId()).toBe("936619743392459");
  });

  it("strips Instagram anti-XSSI prefix before parsing JSON and extracts HTML JSON scripts", () => {
    expect(parseInstagramJson('for (;;);{"ok":true,"items":[1]}')).toEqual({
      ok: true,
      items: [1],
    });

    const html = `
      <html>
        <head>
          <script type="text/javascript">window.x = 1;</script>
          <script type="application/json" data-sjs>{"require":[]}</script>
          <script data-content-len="20" type='application/json'>{"xdt_shortcode_media":{"id":"1"}}</script>
        </head>
      </html>
    `;
    expect(extractScriptsFromHtml(html)).toEqual([
      '{"require":[]}',
      '{"xdt_shortcode_media":{"id":"1"}}',
    ]);
  });

  it("finds media objects deeply inside embedded script JSON", () => {
    const payload = {
      require: [
        [
          "ScheduledServerJS",
          "handle",
          null,
          [
            {
              __bbox: {
                result: {
                  data: {
                    xdt_api__v1__media__shortcode__web_info: {
                      items: [{ id: "123", code: "PRIV1234567" }],
                    },
                  },
                },
              },
            },
          ],
        ],
      ],
    };
    expect(extractMediaFromScriptJson(payload, "PRIV1234567")).toEqual({
      id: "123",
      code: "PRIV1234567",
    });
  });
});

describe("fetchInstagramPostMetadata", () => {
  it("fetches private carousel/video post via Strategy 1 (api_v1_media_info) with session headers", async () => {
    const shortcode = "Df4Cd5oH9Gv";
    const expectedId = shortcodeToMediaId(shortcode);
    const csrfSecret = "super_secret_csrf_token_value";

    const v1Item = {
      id: `${expectedId}_777`,
      pk: expectedId,
      code: shortcode,
      media_type: 8,
      product_type: "carousel_container",
      taken_at: 1_700_000_000,
      caption: { text: "Private family trip" },
      like_count: 42,
      comment_count: 5,
      reshare_count: 2,
      user: {
        pk: "777",
        username: "private.friend",
        full_name: "Private Friend",
        is_private: true,
        is_verified: false,
        profile_pic_url: "https://cdn.example.com/avatar.jpg",
      },
      coauthor_producers: [
        { pk: "888", username: "co.author", full_name: "Co Author", is_private: true },
      ],
      location: { pk: "99", name: "Bandung", city: "Bandung", lat: -6.9, lng: 107.6 },
      usertags: {
        in: [{ user: { pk: "555", username: "tagged.user", full_name: "Tagged" }, position: [0.2, 0.8] }],
      },
      carousel_media: [
        {
          id: "slide1",
          pk: "1001",
          media_type: 1,
          original_width: 1080,
          original_height: 1350,
          accessibility_caption: "Photo 1",
          image_versions2: {
            candidates: [
              { url: "https://cdn.example.com/low.jpg", width: 640, height: 800 },
              { url: "https://cdn.example.com/high.jpg", width: 1080, height: 1350 },
            ],
          },
        },
        {
          id: "slide2",
          pk: "1002",
          media_type: 2,
          original_width: 720,
          original_height: 1280,
          video_duration: 14.5,
          has_audio: true,
          image_versions2: {
            candidates: [{ url: "https://cdn.example.com/poster.jpg", width: 720, height: 1280 }],
          },
          video_versions: [
            { url: "https://cdn.example.com/vid-sd.mp4", width: 480, height: 854, type: 102 },
            { url: "https://cdn.example.com/vid-hd.mp4", width: 720, height: 1280, type: 101 },
          ],
        },
      ],
    };

    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(String(input)).toBe(`https://www.instagram.com/api/v1/media/${expectedId}/info/`);
      expect(init?.credentials).toBe("include");
      expect(headers.get("X-CSRFToken")).toBe(csrfSecret);
      expect(headers.get("X-IG-App-ID")).toBe("999111222");
      expect(headers.get("X-Requested-With")).toBe("XMLHttpRequest");
      return makeResponse(JSON.stringify({ items: [v1Item], status: "ok" }));
    }) as unknown as typeof fetch;

    const doc = {
      querySelectorAll: () =>
        [{ textContent: '{"appId":"999111222"}' }] as unknown as NodeListOf<Element>,
    };

    const result = await fetchInstagramPostMetadata(
      `https://www.instagram.com/p/${shortcode}/?utm_source=ig_web`,
      {
        fetchFn,
        origin: "https://www.instagram.com",
        cookie: `sessionid=secret_cookie; csrftoken=${csrfSecret}`,
        doc,
      }
    );

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.metadata.source).toBe("api_v1_media_info");
    expect(result.metadata.isPrivateAccount).toBe(true);
    expect(result.metadata.mediaType).toBe("carousel");
    expect(result.metadata.caption).toBe("Private family trip");
    expect(result.metadata.owner?.username).toBe("private.friend");
    expect(result.metadata.coauthors).toHaveLength(1);
    expect(result.metadata.location?.name).toBe("Bandung");
    expect(result.metadata.taggedUsers[0]?.username).toBe("tagged.user");
    expect(result.metadata.media).toHaveLength(2);
    expect(result.metadata.media[0].imageUrl).toBe("https://cdn.example.com/high.jpg");
    expect(result.metadata.media[1].videoUrl).toBe("https://cdn.example.com/vid-hd.mp4");
    expect(result.metadata.media[1].videoDuration).toBe(14.5);
    expect(result.metadata.media[1].hasAudio).toBe(true);
    expect(result.metadata.raw).toEqual(v1Item);
  });

  it("falls back from extended-shortcode mismatch on Strategy 1 to Strategy 2 (GraphQL ?__a=1&__d=dis)", async () => {
    const extendedShortcode = "C9xYz123456ABCDEFGHIJKLMN_123456789012";
    const graphqlItem = {
      __typename: "GraphVideo",
      id: "4032984317144584623",
      shortcode: extendedShortcode,
      is_video: true,
      display_url: "https://cdn.example.com/reel-thumb.jpg",
      video_url: "https://cdn.example.com/reel.mp4",
      video_duration: 21.2,
      has_audio: true,
      video_view_count: 1500,
      video_play_count: 2200,
      taken_at_timestamp: 1_710_000_000,
      dimensions: { width: 1080, height: 1920 },
      edge_media_to_caption: { edges: [{ node: { text: "Private reel caption" } }] },
      edge_media_preview_like: { count: 99 },
      edge_media_to_parent_comment: { count: 12 },
      clips_music_attribution_info: {
        song_name: "Midnight Track",
        artist_name: "DJ Example",
        audio_id: "554433",
        uses_original_audio: false,
      },
      owner: {
        id: "777",
        username: "private.reels",
        full_name: "Private Reels",
        is_private: true,
        is_verified: true,
        profile_pic_url: "https://cdn.example.com/p.jpg",
      },
    };

    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/media/")) {
        return makeResponse(JSON.stringify({ items: [{ code: "UNRELATED_CODE" }] }));
      }
      if (url.includes("?__a=1&__d=dis")) {
        return makeResponse(`for (;;);${JSON.stringify({ graphql: { shortcode_media: graphqlItem } })}`);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const result = await fetchInstagramPostMetadata(
      `https://www.instagram.com/reel/${extendedShortcode}/`,
      { fetchFn, origin: "https://www.instagram.com" }
    );

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.metadata.source).toBe("web_a1_json");
    expect(result.metadata.mediaType).toBe("video");
    expect(result.metadata.caption).toBe("Private reel caption");
    expect(result.metadata.metrics).toEqual({
      likeCount: 99,
      commentCount: 12,
      playCount: 2200,
      viewCount: 1500,
      reshareCount: null,
    });
    expect(result.metadata.music).toEqual({
      title: "Midnight Track",
      artist: "DJ Example",
      audioId: "554433",
      isOriginalAudio: false,
    });
    expect(result.metadata.media[0].videoUrl).toBe("https://cdn.example.com/reel.mp4");
  });

  it("uses Strategy 3a (document_script_json) when currently viewing the post page", async () => {
    const shortcode = "PRIV999AAAB";
    const ssrItem = {
      id: "987654321_1",
      pk: "987654321",
      code: shortcode,
      media_type: 1,
      taken_at: 1_720_000_000,
      user: { pk: "1", username: "locked.acct", is_private: true },
      image_versions2: {
        candidates: [{ url: "https://cdn.example.com/ssr.jpg", width: 1080, height: 1080 }],
      },
    };

    const fetchFn = vi.fn(async () => makeResponse("{}", { status: 404 })) as unknown as typeof fetch;
    const doc = {
      querySelectorAll: (selector: string) => {
        if (selector === 'script[type="application/json"]') {
          return [
            {
              textContent: JSON.stringify({
                require: [
                  [
                    "x",
                    "y",
                    null,
                    [{ data: { xdt_api__v1__media__shortcode__web_info: { items: [ssrItem] } } }],
                  ],
                ],
              }),
            },
          ] as unknown as NodeListOf<Element>;
        }
        return [] as unknown as NodeListOf<Element>;
      },
    };

    const result = await fetchInstagramPostMetadata(`https://www.instagram.com/p/${shortcode}/`, {
      fetchFn,
      currentPageUrl: `https://www.instagram.com/p/${shortcode}/?img_index=1`,
      doc,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.metadata.source).toBe("document_script_json");
    expect(result.metadata.owner?.username).toBe("locked.acct");
    expect(result.metadata.media[0].imageUrl).toBe("https://cdn.example.com/ssr.jpg");
  });

  it("uses Strategy 3b (html_ssr_json) for /share/ URLs that redirect to a reel", async () => {
    const shareUrl = "https://www.instagram.com/share/reel/BA12345678/";
    const resolvedShortcode = "ReElRedirect1";
    const ssrHtml = `
      <!doctype html>
      <html>
        <body>
          <script type="application/json">{"xdt_api__v1__media__shortcode__web_info":{"items":[{"id":"555","code":"${resolvedShortcode}","media_type":2,"video_versions":[{"url":"https://cdn.example.com/shared-reel.mp4","width":1080,"height":1920,"type":101}],"user":{"pk":"2","username":"shared.creator","is_private":false}}]}}</script>
        </body>
      </html>
    `;

    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("?__a=1&__d=dis")) {
        return makeResponse("{}", { status: 404 });
      }
      expect(url).toBe("https://www.instagram.com/share/reel/BA12345678/");
      expect(extractInstagramShortcode("https://www.instagram.com/reel/ReElRedirect1/")).toBe(
        resolvedShortcode
      );
      return makeResponse(ssrHtml, {
        status: 200,
        url: `https://www.instagram.com/reel/${resolvedShortcode}/`,
      });
    }) as unknown as typeof fetch;

    const result = await fetchInstagramPostMetadata(shareUrl, { fetchFn });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.metadata.source).toBe("html_ssr_json");
    expect(result.metadata.shortcode).toBe(resolvedShortcode);
    expect(result.metadata.media[0].videoUrl).toBe("https://cdn.example.com/shared-reel.mp4");
  });

  it("returns attempt diagnostics when all strategies fail", async () => {
    const fetchFn = vi.fn(async () => makeResponse("Not found", { status: 401 })) as unknown as typeof fetch;
    const result = await fetchInstagramPostMetadata("https://www.instagram.com/p/Df4Cd5oH9Gv/", {
      fetchFn,
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.attempts.map((a) => a.strategy)).toEqual([
      "api_v1_media_info",
      "web_a1_json",
      "html_ssr_json",
    ]);
    expect(result.attempts.every((a) => a.status === 401)).toBe(true);
  });
});

describe("fetchInstagramStoryMetadata", () => {
  const storyUrl = "https://www.instagram.com/stories/alice/3512345678901234567/?r=1";

  it("fetches the story by media id from the URL", async () => {
    const fetchFn = vi.fn(async () =>
      makeResponse(
        JSON.stringify({
          items: [{ pk: "3512345678901234567", user: { pk: "9", username: "alice" } }],
        })
      )
    ) as unknown as typeof fetch;

    const result = await fetchInstagramStoryMetadata(storyUrl, { fetchFn });

    expect(fetchFn).toHaveBeenCalledWith(
      "https://www.instagram.com/api/v1/media/3512345678901234567/info/",
      expect.objectContaining({ credentials: "include" })
    );
    if (!result.ok) throw new Error("expected success");
    expect(result.metadata.url).toBe("https://www.instagram.com/stories/alice/3512345678901234567/");
    expect(result.metadata.owner?.username).toBe("alice");
  });

  it("reports the failed attempt on HTTP errors", async () => {
    const fetchFn = vi.fn(async () => makeResponse("", { status: 404 })) as unknown as typeof fetch;
    const result = await fetchInstagramStoryMetadata(storyUrl, { fetchFn });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.attempts).toEqual([{ strategy: "api_v1_media_info", reason: "HTTP 404" }]);
  });

  it("picks the story matching the on-screen media when the URL has no id", async () => {
    const story = (pk: string, file: string) => ({
      pk,
      user: { pk: "9", username: "alice" },
      image_versions2: {
        candidates: [{ url: `https://cdn.example.com/v/t51/${file}?stp=dst-jpg_e35`, width: 1080, height: 1920 }],
      },
    });
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/web_profile_info/?username=alice")) {
        return makeResponse(JSON.stringify({ data: { user: { id: "9" } } }));
      }
      if (url.includes("/feed/reels_media/?reel_ids=9")) {
        return makeResponse(
          JSON.stringify({ reels: { "9": { items: [story("111", "a_n.jpg"), story("222", "b_n.jpg")] } } })
        );
      }
      return makeResponse("", { status: 404 });
    }) as unknown as typeof fetch;

    const result = await fetchInstagramStoryMetadata(
      "https://www.instagram.com/stories/alice/",
      { fetchFn },
      ["https://scontent.cdninstagram.com/v/t51/b_n.jpg?stp=dst-jpg_s640x640"]
    );

    if (!result.ok) throw new Error("expected success");
    expect(result.metadata.pk).toBe("222");
    expect(result.metadata.source).toBe("api_v1_reels_media");
    expect(result.metadata.url).toBe("https://www.instagram.com/stories/alice/222/");
  });

  it("strips userId suffix from pk in resolved story metadata.url", async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/web_profile_info/?username=alice")) {
        return makeResponse(JSON.stringify({ data: { user: { id: "9" } } }));
      }
      if (url.includes("/feed/reels_media/?reel_ids=9")) {
        return makeResponse(
          JSON.stringify({
            reels: {
              "9": {
                items: [
                  {
                    pk: "3512345678901234567_999",
                    user: { pk: "9", username: "alice" },
                    image_versions2: {
                      candidates: [
                        { url: "https://cdn.example.com/v/t51/suffixed_n.jpg", width: 1080, height: 1920 },
                      ],
                    },
                  },
                ],
              },
            },
          })
        );
      }
      return makeResponse("", { status: 404 });
    }) as unknown as typeof fetch;

    const result = await fetchInstagramStoryMetadata(
      "https://www.instagram.com/stories/alice/",
      { fetchFn },
      ["https://cdn.example.com/v/t51/suffixed_n.jpg"]
    );

    if (!result.ok) throw new Error("expected success");
    expect(result.metadata.url).toBe(
      "https://www.instagram.com/stories/alice/3512345678901234567/"
    );
  });

  it("propagates Instagram HTTP 429 as RATE_LIMITED with optional Retry-After", async () => {
    const withRetryAfter = vi.fn(async () =>
      makeResponse("rate limited", { status: 429, headers: { "Retry-After": "45" } })
    ) as unknown as typeof fetch;

    const r1 = await fetchInstagramStoryMetadata(
      "https://www.instagram.com/stories/alice/111/",
      { fetchFn: withRetryAfter }
    );
    expect(r1.ok).toBe(false);
    if (r1.ok) throw new Error("expected failure");
    expect(r1.code).toBe("RATE_LIMITED");
    expect(r1.retryAfterSeconds).toBe(45);

    const withoutRetryAfter = vi.fn(async () =>
      makeResponse("rate limited", { status: 429 })
    ) as unknown as typeof fetch;

    const r2 = await fetchInstagramStoryMetadata(
      "https://www.instagram.com/stories/alice/111/",
      { fetchFn: withoutRetryAfter }
    );
    expect(r2.ok).toBe(false);
    if (r2.ok) throw new Error("expected failure");
    expect(r2.code).toBe("RATE_LIMITED");
    expect(r2.retryAfterSeconds).toBeUndefined();
  });

  it("archives a single-item id-less story even when screen hints are empty and enriches owner and productType", async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/web_profile_info/?username=alice")) {
        return makeResponse(JSON.stringify({ data: { user: { id: "9" } } }));
      }
      if (url.includes("/feed/reels_media/?reel_ids=9")) {
        return makeResponse(
          JSON.stringify({
            reels_media: [
              { id: "9", user: { pk: "9", username: "alice", is_private: false }, items: [] },
              {
                id: "highlight:123",
                reel_type: "highlight_reel",
                user: { pk: "9", username: "alice" },
                items: [
                  {
                    pk: "999",
                    media_type: 1,
                    image_versions2: {
                      candidates: [{ url: "https://cdn.example.com/highlight.jpg", width: 1080, height: 1920 }],
                    },
                  },
                ],
              },
              {
                id: "9",
                user: { pk: "9", username: "alice", is_private: false },
                items: [
                  {
                    pk: "444",
                    media_type: 2,
                    image_versions2: {
                      candidates: [{ url: "https://cdn.example.com/thumb444.jpg", width: 1080, height: 1920 }],
                    },
                    video_versions: [
                      { url: "https://cdn.example.com/video444.mp4", width: 1080, height: 1920, type: 101 },
                    ],
                  },
                ],
              },
            ],
          })
        );
      }
      return makeResponse("", { status: 404 });
    }) as unknown as typeof fetch;

    const result = await fetchInstagramStoryMetadata(
      "https://www.instagram.com/stories/alice/",
      { fetchFn },
      { mediaUrls: [], takenAtTimestamps: [] }
    );

    if (!result.ok) throw new Error("expected success");
    expect(result.metadata.pk).toBe("444");
    expect(result.metadata.productType).toBe("story");
    expect(result.metadata.owner?.username).toBe("alice");
    expect(result.metadata.owner?.isPrivate).toBe(false);
    expect(result.metadata.media[0].videoUrl).toBe("https://cdn.example.com/video444.mp4");
  });

  it("matches multi-story reels by filename stem and exact taken_at timestamp", async () => {
    const ts1 = 1_713_348_930;
    const ts2 = 1_713_348_931;
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/web_profile_info/?username=alice")) {
        return makeResponse(JSON.stringify({ data: { user: { id: "9" } } }));
      }
      if (url.includes("/feed/reels_media/?reel_ids=9")) {
        return makeResponse(
          JSON.stringify({
            reels: {
              "9": {
                user: { pk: "9", username: "alice" },
                items: [
                  {
                    pk: "101",
                    taken_at: ts1,
                    media_type: 1,
                    image_versions2: {
                      candidates: [
                        {
                          url: "https://cdn.example.com/v/t51/123456789012345_n.jpg",
                          width: 1080,
                          height: 1920,
                        },
                      ],
                    },
                  },
                  {
                    pk: "102",
                    taken_at_timestamp: ts2,
                    media_type: 2,
                    image_versions2: {
                      candidates: [
                        {
                          url: "https://cdn.example.com/v/t51/999999999999999_n.jpg",
                          width: 1080,
                          height: 1920,
                        },
                      ],
                    },
                    video_versions: [
                      { url: "https://cdn.example.com/video102.mp4", width: 1080, height: 1920, type: 101 },
                    ],
                  },
                ],
              },
            },
          })
        );
      }
      return makeResponse("", { status: 404 });
    }) as unknown as typeof fetch;

    // Match story 101 by .webp cover stem against .jpg candidate
    const stemMatch = await fetchInstagramStoryMetadata(
      "https://www.instagram.com/stories/alice/",
      { fetchFn },
      { mediaUrls: ["https://scontent.cdninstagram.com/v/t51/123456789012345_n.webp?stp=c0,0"] }
    );
    if (!stemMatch.ok) throw new Error("expected stem match");
    expect(stemMatch.metadata.pk).toBe("101");

    // Match story 101 even when batch-uploaded 1s apart from story 102
    const timeMatch = await fetchInstagramStoryMetadata(
      "https://www.instagram.com/stories/alice/",
      { fetchFn },
      { takenAtTimestamps: [ts1] }
    );
    if (!timeMatch.ok) throw new Error("expected timestamp match");
    expect(timeMatch.metadata.pk).toBe("101");

    const secondTimeMatch = await fetchInstagramStoryMetadata(
      "https://www.instagram.com/stories/alice/",
      { fetchFn },
      { takenAtTimestamps: [ts2] }
    );
    if (!secondTimeMatch.ok) throw new Error("expected second timestamp match");
    expect(secondTimeMatch.metadata.pk).toBe("102");
  });

  it("upgrades incomplete video items via media info and falls back to document_script_json or html_ssr_json", async () => {
    const activeTakenAt = 1_733_700_000;
    const doc = {
      querySelectorAll: () =>
        [
          {
            textContent: JSON.stringify({
              xdt_api__v1__feed__reels_media: {
                reels_media: [
                  {
                    id: "9",
                    user: { pk: "9", username: "alice" },
                    items: [
                      {
                        pk: "555",
                        taken_at: activeTakenAt,
                        media_type: 2,
                        image_versions2: {
                          candidates: [{ url: "https://cdn.example.com/thumb555.jpg", width: 1080, height: 1920 }],
                        },
                      },
                    ],
                  },
                ],
              },
            }),
          },
        ] as unknown as NodeListOf<Element>,
    };

    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/web_profile_info/")) {
        return makeResponse("error", { status: 500 });
      }
      if (url.includes("/api/v1/media/555/info/")) {
        return makeResponse(
          JSON.stringify({
            items: [
              {
                pk: "555",
                taken_at: activeTakenAt,
                media_type: 2,
                image_versions2: {
                  candidates: [{ url: "https://cdn.example.com/thumb555.jpg", width: 1080, height: 1920 }],
                },
                video_versions: [
                  { url: "https://cdn.example.com/video555.mp4", width: 1080, height: 1920, type: 101 },
                ],
              },
            ],
          })
        );
      }
      return makeResponse("", { status: 404 });
    }) as unknown as typeof fetch;

    expect(
      extractStoryReelsFromScriptJson(JSON.parse(doc.querySelectorAll()[0].textContent), "alice")
    ).toHaveLength(1);

    // Rejects stale single item in document_script_json when hints are empty.
    const emptyHintsResult = await fetchInstagramStoryMetadata(
      "https://www.instagram.com/stories/alice/",
      { fetchFn, doc },
      { mediaUrls: [], takenAtTimestamps: [] }
    );
    expect(emptyHintsResult.ok).toBe(false);

    // Succeeds and upgrades incomplete video when timestamp hint matches.
    const result = await fetchInstagramStoryMetadata(
      "https://www.instagram.com/stories/alice/",
      { fetchFn, doc },
      { takenAtTimestamps: [activeTakenAt] }
    );

    if (!result.ok) throw new Error("expected success");
    expect(result.metadata.pk).toBe("555");
    expect(result.metadata.productType).toBe("story");
    expect(result.metadata.owner?.username).toBe("alice");
    expect(result.metadata.media[0].videoUrl).toBe("https://cdn.example.com/video555.mp4");
  });

  it("falls back to html_ssr_json on 500, and skips SSR fetch while preserving 429 Retry-After", async () => {
    const ssrHtml = `
      <html><body>
        <script type="application/json">${JSON.stringify({
          xdt_api__v1__feed__reels_media: {
            reels_media: [
              {
                id: "77",
                user: { pk: "77", username: "ruangsuaravokal" },
                items: [
                  {
                    id: "SW5zdGFncmFtTWVkaWE6MQ==",
                    code: "Df4Cd5oH9Gv",
                    media_type: 1,
                    image_versions2: {
                      candidates: [
                        { url: "https://cdn.example.com/ssr_story.jpg", width: 1080, height: 1920 },
                      ],
                    },
                  },
                ],
              },
            ],
          },
        })}</script>
      </body></html>
    `;

    const fetch500 = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/web_profile_info/")) {
        return makeResponse("error", { status: 500 });
      }
      if (url === "https://www.instagram.com/stories/ruangsuaravokal/") {
        return makeResponse(ssrHtml, { status: 200 });
      }
      return makeResponse("", { status: 404 });
    }) as unknown as typeof fetch;

    const ssrResult = await fetchInstagramStoryMetadata(
      "https://www.instagram.com/stories/ruangsuaravokal/",
      { fetchFn: fetch500 }
    );
    if (!ssrResult.ok) throw new Error("expected success");
    expect(ssrResult.metadata.source).toBe("html_ssr_json");
    expect(ssrResult.metadata.pk).toBe("4032984317144584623");
    expect(ssrResult.metadata.owner?.username).toBe("ruangsuaravokal");

    const fetch429 = vi.fn(async () =>
      makeResponse("rate limited", { status: 429, headers: { "Retry-After": "45" } })
    ) as unknown as typeof fetch;

    const rateLimited = await fetchInstagramStoryMetadata(
      "https://www.instagram.com/stories/ruangsuaravokal/",
      { fetchFn: fetch429 }
    );
    expect(rateLimited.ok).toBe(false);
    if (rateLimited.ok) throw new Error("expected failure");
    expect(rateLimited.code).toBe("RATE_LIMITED");
    expect(rateLimited.retryAfterSeconds).toBe(45);
    expect(fetch429).toHaveBeenCalledTimes(1);
  });
});

describe("normalizeInstagramMediaItem pk fallback", () => {
  it("falls back pk to shortcodeToMediaId when pk and id are missing", async () => {
    const { normalizeInstagramMediaItem } = await import(
      "@/lib/instagram/metadata"
    );

    const metadata = normalizeInstagramMediaItem(
      {
        code: "Df_U_eYPYE_",
        media_type: 1,
        user: { username: "kten001" },
        image_versions2: {
          candidates: [{ url: "https://cdn.example.com/photo.jpg", width: 1080, height: 1440 }],
        },
      },
      { url: "https://www.instagram.com/p/Df_U_eYPYE_/", source: "html_ssr_json" }
    );
    expect(metadata.pk).toBe("4035036114023448895");
  });
});
