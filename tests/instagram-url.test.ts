import { describe, expect, it } from "vitest";
import {
  extractInstagramProfileUsername,
  extractInstagramShortcode,
  isAllowedInstagramOrigin,
  normalizeInstagramPostUrl,
  parseInstagramStoryUrl,
  shortcodeToMediaId,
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
      "https://www.instagram.com/sofia1801_/p/AbC123/",
      "https://www.instagram.com/sofia1801_/p/AbC123/",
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
    expect(validateInstagramUsername("sofia1801_")).toBe("sofia1801_");
    expect(validateInstagramUsername("_sofia")).toBe("_sofia");
    expect(validateInstagramUsername("_")).toBe("_");
    expect(validateInstagramUsername("__")).toBe("__");
    expect(validateInstagramUsername(`${"a".repeat(29)}_`)).toBe(`${"a".repeat(29)}_`);
    expect(validateInstagramUsername("_".repeat(30))).toBe("_".repeat(30));

    expect(validateInstagramUsername("alice..bob")).toBeNull();
    expect(validateInstagramUsername("_.._")).toBeNull();
    expect(validateInstagramUsername("a.._")).toBeNull();
    expect(validateInstagramUsername(".alice")).toBeNull();
    expect(validateInstagramUsername("alice.")).toBeNull();
    expect(validateInstagramUsername(".")).toBeNull();
    expect(validateInstagramUsername("_.")).toBeNull();
    expect(validateInstagramUsername("._")).toBeNull();
    expect(validateInstagramUsername(`${"a".repeat(30)}_`)).toBeNull();
    expect(validateInstagramUsername("_".repeat(31))).toBeNull();
    expect(validateInstagramUsername("explore")).toBeNull();
    expect(validateInstagramUsername("../admin")).toBeNull();
  });
});

describe("extractInstagramProfileUsername", () => {
  it("returns the username only for profile root pages", () => {
    expect(extractInstagramProfileUsername("https://www.instagram.com/Alice.Doe/")).toBe("alice.doe");
    expect(extractInstagramProfileUsername("https://instagram.com/alice?hl=en")).toBe("alice");
    expect(extractInstagramProfileUsername("https://www.instagram.com/sofia1801_/")).toBe("sofia1801_");
    expect(extractInstagramProfileUsername("https://www.instagram.com/_sofia/")).toBe("_sofia");
    expect(extractInstagramProfileUsername("https://www.instagram.com/p/AbC123/")).toBeNull();
    expect(extractInstagramProfileUsername("https://www.instagram.com/alice/reels/")).toBeNull();
    expect(extractInstagramProfileUsername("https://www.instagram.com/explore/")).toBeNull();
    expect(extractInstagramProfileUsername("https://www.instagram.com/")).toBeNull();
    expect(extractInstagramProfileUsername("https://evil.com/alice/")).toBeNull();
    expect(extractInstagramProfileUsername("not a url")).toBeNull();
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

describe("extractInstagramShortcode", () => {
  it.each([
    ["https://www.instagram.com/p/Df4Cd5oH9Gv/", "Df4Cd5oH9Gv"],
    ["https://www.instagram.com/reel/Cx1a2b3c/?utm_source=ig", "Cx1a2b3c"],
    ["https://m.instagram.com/reels/Cx1a2b3c/", "Cx1a2b3c"],
    ["https://instagr.am/tv/TV_99/", "TV_99"],
    ["https://www.instagram.com/alice.doe/p/AbC123_-/", "AbC123_-"],
    ["https://www.instagram.com/sofia1801_/p/AbC123/", "AbC123"],
    ["https://www.instagram.com/p/C9xYz123456ABCDEFGHIJKLMN_1234567890/", "C9xYz123456ABCDEFGHIJKLMN_1234567890"],
  ])("extracts shortcode from %s -> %s", (input, expected) => {
    expect(extractInstagramShortcode(input)).toBe(expected);
  });

  it.each([
    "https://www.instagram.com/share/BA12345678/",
    "https://www.instagram.com/share/p/BA12345678/",
    "https://www.instagram.com/share/reel/BA12345678/",
    "https://www.instagram.com/alice/",
    "https://evil.com/p/AbC123/",
    null,
  ])("returns null for %j", (input) => {
    expect(extractInstagramShortcode(input)).toBeNull();
  });
});

describe("shortcodeToMediaId", () => {
  it("decodes standard 64-bit Instagram shortcodes with BigInt precision", () => {
    expect(shortcodeToMediaId("Df4Cd5oH9Gv")).toBe("4032984317144584623");
    expect(shortcodeToMediaId("B")).toBe("1");
    expect(shortcodeToMediaId("C")).toBe("2");
  });

  it("rejects empty strings, zero-valued shortcodes, invalid characters, and oversized codes", () => {
    expect(shortcodeToMediaId(null)).toBeNull();
    expect(shortcodeToMediaId("")).toBeNull();
    expect(shortcodeToMediaId("AAAA")).toBeNull();
    expect(shortcodeToMediaId("abc$123")).toBeNull();
    expect(shortcodeToMediaId("A".repeat(29))).toBeNull();
  });
});

describe("parseInstagramStoryUrl", () => {
  it("parses a story URL into canonical url, username and media id", () => {
    expect(
      parseInstagramStoryUrl("https://m.instagram.com/stories/Alice.Example/3512345678901234567?r=1")
    ).toEqual({
      url: "https://www.instagram.com/stories/alice.example/3512345678901234567/",
      username: "alice.example",
      mediaId: "3512345678901234567",
    });
  });

  it("accepts the id-less URL of the first story opened", () => {
    expect(parseInstagramStoryUrl("https://www.instagram.com/stories/alice")).toEqual({
      url: "https://www.instagram.com/stories/alice/",
      username: "alice",
      mediaId: null,
    });
    expect(parseInstagramStoryUrl("https://www.instagram.com/stories/sofia1801_/")).toEqual({
      url: "https://www.instagram.com/stories/sofia1801_/",
      username: "sofia1801_",
      mediaId: null,
    });
  });

  it.each([
    "https://www.instagram.com/stories/highlights/17912345678901234/",
    "https://www.instagram.com/stories/alice/abc/",
    "https://evil.com/stories/alice/123/",
    "https://www.instagram.com:8443/stories/alice/123/",
    "https://www.instagram.com/p/AbC123/",
  ])("rejects %s", (url) => {
    expect(parseInstagramStoryUrl(url)).toBeNull();
  });
});
