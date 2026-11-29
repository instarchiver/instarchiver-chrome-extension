import { describe, expect, it } from "vitest";
import {
  isAllowedInstagramOrigin,
  normalizeInstagramPostUrl,
  validateInstagramUsername,
} from "@/lib/instagram/url";

describe("normalizeInstagramPostUrl", () => {
  it.each([
    [
      "https://www.instagram.com/p/C_abc123-/?utm_source=ig_web_copy_link",
      "https://www.instagram.com/p/C_abc123-/",
    ],
    [
      "http://instagram.com/reel/Cx1a2b3c#frag",
      "https://www.instagram.com/reel/Cx1a2b3c/",
    ],
    [
      "https://m.instagram.com/reels/Cx1a2b3c/",
      "https://www.instagram.com/reels/Cx1a2b3c/",
    ],
    [
      "https://instagr.am/tv/TV_99/",
      "https://www.instagram.com/tv/TV_99/",
    ],
    [
      "https://www.instagram.com/Alice.Example/p/AbC123/",
      "https://www.instagram.com/Alice.Example/p/AbC123/",
    ],
    [
      "https://www.instagram.com/share/BA12345678/",
      "https://www.instagram.com/share/BA12345678/",
    ],
    [
      "https://www.instagram.com/share/p/BA12345678",
      "https://www.instagram.com/share/p/BA12345678/",
    ],
    [
      "https://www.instagram.com/share/reel/BA12345678/",
      "https://www.instagram.com/share/reel/BA12345678/",
    ],
    [
      `https://www.instagram.com/p/Df4Cd5oH9Gv/?tracking=${"x".repeat(2500)}`,
      "https://www.instagram.com/p/Df4Cd5oH9Gv/",
    ],
  ])("normalizes %s -> %s", (input, expected) => {
    expect(normalizeInstagramPostUrl(input)).toBe(expected);
  });

  it.each([
    "",
    "   ",
    null,
    123,
    "ftp://www.instagram.com/p/AbC123/",
    "https://evil.com/p/AbC123/",
    "https://user:pass@www.instagram.com/p/AbC123/",
    "https://www.instagram.com:443/p/AbC123/",
    "https://www.instagram.com:8443/p/AbC123/",
    "https://www.instagram.com/stories/alice/123/",
    "https://www.instagram.com/reels/audio/123/",
    "https://www.instagram.com/alice/",
    "https://www.instagram.com/../p/AbC123/",
    "https://www.instagram.com/./p/AbC123/",
    "https://www.instagram.com/explore/p/AbC123/",
    "https://www.instagram.com/p/p/AbC123/",
    "https://www.instagram.com/alice..bob/p/AbC123/",
    "https://www.instagram.com/share/stories/",
    "https://www.instagram.com/P/AbC123/",
    "https://www.instagram.com/p/AbC123\n/",
  ])("rejects invalid input %j", (bad) => {
    expect(normalizeInstagramPostUrl(bad)).toBeNull();
  });
});

describe("validateInstagramUsername", () => {
  it("normalizes valid usernames and rejects reserved or malformed inputs", () => {
    expect(validateInstagramUsername(" @Alice.Doe_1 ")).toBe("alice.doe_1");
    expect(validateInstagramUsername("alice..bob")).toBeNull();
    expect(validateInstagramUsername("explore")).toBeNull();
    expect(validateInstagramUsername("../admin")).toBeNull();
  });
});

describe("isAllowedInstagramOrigin", () => {
  it("accepts only HTTPS Instagram web origins", () => {
    expect(isAllowedInstagramOrigin("https://www.instagram.com/p/AbC/")).toBe(true);
    expect(isAllowedInstagramOrigin("https://instagram.com/reel/AbC/")).toBe(true);
    expect(isAllowedInstagramOrigin("https://m.instagram.com/")).toBe(true);
    expect(isAllowedInstagramOrigin("http://www.instagram.com/p/AbC/")).toBe(false);
    expect(isAllowedInstagramOrigin("https://evil.com/p/AbC/")).toBe(false);
    expect(isAllowedInstagramOrigin(undefined)).toBe(false);
  });
});
