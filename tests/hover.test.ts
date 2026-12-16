import { describe, expect, it } from "vitest";
import {
  clampHoverPosition,
  collectStoryScreenHints,
  findArticleAnchorElement,
  findArticlePermalinkUrl,
  resolveHoveredPost,
} from "@/lib/instagram/hover";

function makeAnchor(
  href: string,
  {
    hasTime = false,
    rect = { top: 40, right: 440, bottom: 340, left: 40, width: 400, height: 300 },
  }: {
    hasTime?: boolean;
    rect?: {
      top: number;
      right: number;
      bottom: number;
      left: number;
      width: number;
      height: number;
    };
  } = {}
) {
  return {
    href,
    getAttribute: (name: string) => (name === "href" ? href : null),
    querySelector: (selector: string) => (selector === "time" && hasTime ? {} : null),
    querySelectorAll: () => [],
    getBoundingClientRect: () => rect,
  };
}

describe("clampHoverPosition", () => {
  it("positions inside the bottom-right corner of visible tiles and articles", () => {
    expect(
      clampHoverPosition(
        { top: 100, right: 500, bottom: 500, left: 100, width: 400, height: 400 },
        { width: 1280, height: 800 }
      )
    ).toEqual({ top: 490, left: 490 });
  });

  it("clamps partially scrolled top and bottom edges into the visible viewport", () => {
    expect(
      clampHoverPosition(
        { top: -530, right: 900, bottom: 30, left: 400, width: 500, height: 560 },
        { width: 1280, height: 800 }
      )
    ).toEqual({ top: 52, left: 890 });

    expect(
      clampHoverPosition(
        { top: 500, right: 900, bottom: 950, left: 400, width: 500, height: 450 },
        { width: 1280, height: 800 }
      )
    ).toEqual({ top: 788, left: 890 });
  });

  it("returns null for tiny links or completely offscreen elements", () => {
    expect(
      clampHoverPosition(
        { top: 10, right: 80, bottom: 50, left: 10, width: 70, height: 40 },
        { width: 1280, height: 800 }
      )
    ).toBeNull();

    expect(
      clampHoverPosition(
        { top: 900, right: 500, bottom: 1300, left: 100, width: 400, height: 400 },
        { width: 1280, height: 800 }
      )
    ).toBeNull();
  });
});

describe("findArticlePermalinkUrl", () => {
  it("prefers the timestamp permalink inside a feed article and falls back cleanly", () => {
    const articleWithTime = {
      querySelectorAll: () => [
        makeAnchor("https://www.instagram.com/alice/"),
        makeAnchor("https://www.instagram.com/p/FirstPost/", { hasTime: false }),
        makeAnchor("https://www.instagram.com/p/TimestampPost/?img_index=2", {
          hasTime: true,
        }),
      ],
    } as unknown as Element;

    expect(findArticlePermalinkUrl(articleWithTime)).toBe(
      "https://www.instagram.com/p/TimestampPost/"
    );

    const articleFallback = {
      querySelectorAll: () => [
        makeAnchor("https://www.instagram.com/explore/"),
        makeAnchor("https://www.instagram.com/reel/ReelCode9/"),
      ],
    } as unknown as Element;

    expect(findArticlePermalinkUrl(articleFallback)).toBe(
      "https://www.instagram.com/reel/ReelCode9/"
    );
  });
});

describe("findArticleAnchorElement & resolveHoveredPost", () => {
  it("picks the largest media node in an article and resolves grid tiles", () => {
    const avatar = {
      getBoundingClientRect: () => ({ width: 32, height: 32 }),
    };
    const mainMedia = {
      getBoundingClientRect: () => ({ width: 480, height: 600 }),
    };
    const article = {
      querySelectorAll: (sel: string) => {
        if (sel === "video, img") return [avatar, mainMedia];
        if (sel === "a[href]") {
          return [makeAnchor("https://www.instagram.com/p/FeedPost1/", { hasTime: true })];
        }
        return [];
      },
    } as unknown as Element;

    expect(findArticleAnchorElement(article)).toBe(mainMedia);

    const targetInArticle = {
      closest: (selector: string) => {
        if (selector === "a[href]") return null;
        if (selector === "article") return article;
        return null;
      },
    } as unknown as Element;

    expect(resolveHoveredPost(targetInArticle)).toEqual({
      element: article,
      anchorElement: mainMedia,
      url: "https://www.instagram.com/p/FeedPost1/",
    });

    const gridTile = makeAnchor("https://www.instagram.com/reel/GridReel1/");
    const targetInTile = {
      closest: (selector: string) => (selector === "a[href]" ? gridTile : null),
    } as unknown as Element;

    expect(resolveHoveredPost(targetInTile)).toEqual({
      element: gridTile,
      anchorElement: gridTile,
      url: "https://www.instagram.com/reel/GridReel1/",
    });
  });

  it("uses child media bounds for inline 0x0 anchors and resolves non-article card containers", () => {
    const childImage = {
      getBoundingClientRect: () => ({
        top: 20,
        right: 320,
        bottom: 320,
        left: 20,
        width: 300,
        height: 300,
      }),
    };
    const inlineAnchor = {
      href: "https://www.instagram.com/p/InlinePost1/",
      getAttribute: () => "/p/InlinePost1/",
      getBoundingClientRect: () => ({ top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0 }),
      querySelectorAll: (sel: string) => (sel === "video, img" ? [childImage] : []),
    };
    const inlineTarget = {
      closest: (selector: string) => (selector === "a[href]" ? inlineAnchor : null),
    } as unknown as Element;

    expect(resolveHoveredPost(inlineTarget)).toEqual({
      element: inlineAnchor,
      anchorElement: childImage,
      url: "https://www.instagram.com/p/InlinePost1/",
    });

    const reelVideo = {
      getBoundingClientRect: () => ({
        top: 50,
        right: 450,
        bottom: 750,
        left: 50,
        width: 400,
        height: 700,
      }),
    };
    const reelCard = {
      tagName: "DIV",
      getBoundingClientRect: () => ({
        top: 50,
        right: 450,
        bottom: 750,
        left: 50,
        width: 400,
        height: 700,
      }),
      querySelectorAll: (sel: string) => {
        if (sel === "video, img") return [reelVideo];
        if (sel === "a[href]") return [makeAnchor("https://www.instagram.com/reel/CardReel1/")];
        return [];
      },
      parentElement: null,
    };
    const targetInsideReel = {
      tagName: "VIDEO",
      closest: () => null,
      getBoundingClientRect: () => ({
        top: 50,
        right: 450,
        bottom: 750,
        left: 50,
        width: 400,
        height: 700,
      }),
      querySelectorAll: () => [],
      parentElement: reelCard,
    } as unknown as Element;

    expect(resolveHoveredPost(targetInsideReel)).toEqual({
      element: reelCard,
      anchorElement: reelVideo,
      url: "https://www.instagram.com/reel/CardReel1/",
    });
  });
});

describe("collectStoryScreenHints", () => {
  it("collects overlapping sibling img URLs (including srcset with descriptors) and valid header timestamps while ignoring side cards, avatars, and invalid dates", () => {
    const activeVideo = {
      tagName: "VIDEO",
      currentSrc: "blob:https://www.instagram.com/11111111-2222-3333-4444-555555555555",
      src: "",
      poster: "",
      getBoundingClientRect: () => ({
        top: 40,
        right: 865,
        bottom: 840,
        left: 415,
        width: 450,
        height: 800,
      }),
      querySelectorAll: () => [],
    };
    const videoCoverImg = {
      tagName: "IMG",
      currentSrc: "https://scontent.cdninstagram.com/v/t51/story_cover_n.jpg?stp=dst-jpg",
      src: "https://scontent.cdninstagram.com/v/t51/story_cover_n.jpg?stp=dst-jpg",
      srcset:
        " https://scontent.cdninstagram.com/v/t51/story_cover_640_n.webp?stp=c0,0 640w, https://scontent.cdninstagram.com/v/t51/story_cover_1080_n.webp 1080w",
      getBoundingClientRect: () => ({
        top: 40,
        right: 865,
        bottom: 840,
        left: 415,
        width: 450,
        height: 800,
      }),
    };
    const avatarImg = {
      tagName: "IMG",
      currentSrc: "https://scontent.cdninstagram.com/v/t51/avatar_32_n.jpg",
      getBoundingClientRect: () => ({
        top: 60,
        right: 465,
        bottom: 92,
        left: 433,
        width: 32,
        height: 32,
      }),
    };
    const sidePreviewCard = {
      tagName: "IMG",
      currentSrc: "https://scontent.cdninstagram.com/v/t51/other_user_story_n.jpg",
      getBoundingClientRect: () => ({
        top: 200,
        right: 1200,
        bottom: 600,
        left: 980,
        width: 220,
        height: 400,
      }),
    };
    const dataUriImg = {
      tagName: "IMG",
      currentSrc: "data:image/png;base64,AAAA",
      getBoundingClientRect: () => ({
        top: 40,
        right: 865,
        bottom: 840,
        left: 415,
        width: 450,
        height: 800,
      }),
    };
    const headerTime = {
      getAttribute: (name: string) => (name === "datetime" ? "2026-12-09T01:00:00.000Z" : null),
      getBoundingClientRect: () => ({
        top: 65,
        right: 520,
        bottom: 85,
        left: 480,
        width: 40,
        height: 20,
      }),
    };
    const invalidTime = {
      getAttribute: (name: string) => (name === "datetime" ? "not-a-date" : null),
      getBoundingClientRect: () => ({
        top: 65,
        right: 520,
        bottom: 85,
        left: 480,
        width: 40,
        height: 20,
      }),
    };
    const sideCardTime = {
      getAttribute: (name: string) => (name === "datetime" ? "2026-12-09T00:00:00.000Z" : null),
      getBoundingClientRect: () => ({
        top: 220,
        right: 1050,
        bottom: 240,
        left: 1010,
        width: 40,
        height: 20,
      }),
    };

    const root = {
      querySelectorAll: (selector: string) => {
        if (selector === "video, img") {
          return [activeVideo, videoCoverImg, avatarImg, sidePreviewCard, dataUriImg];
        }
        if (selector === "time[datetime]") {
          return [headerTime, invalidTime, sideCardTime];
        }
        return [];
      },
    } as unknown as Pick<ParentNode, "querySelectorAll">;

    const hints = collectStoryScreenHints(root, { width: 1280, height: 900 });
    expect(hints).toEqual({
      mediaUrls: [
        "https://scontent.cdninstagram.com/v/t51/story_cover_n.jpg?stp=dst-jpg",
        "https://scontent.cdninstagram.com/v/t51/story_cover_640_n.webp?stp=c0,0",
        "https://scontent.cdninstagram.com/v/t51/story_cover_1080_n.webp",
      ],
      takenAtTimestamps: [Math.floor(Date.parse("2026-12-09T01:00:00.000Z") / 1000)],
    });
  });

  it("prefers centered 16:9 landscape video over taller side card and keeps header time", () => {
    const landscapeVideo = {
      tagName: "VIDEO",
      currentSrc: "blob:https://www.instagram.com/landscape",
      poster: "https://cdn.example.com/v/t51/landscape_poster_123456.jpg",
      getBoundingClientRect: () => ({
        top: 262,
        right: 815,
        bottom: 458,
        left: 465,
        width: 350,
        height: 196,
      }),
      querySelectorAll: () => [],
    };
    const sideCard = {
      tagName: "IMG",
      currentSrc: "https://cdn.example.com/v/t51/side_card_story.jpg",
      getBoundingClientRect: () => ({
        top: 170,
        right: 1180,
        bottom: 543,
        left: 970,
        width: 210,
        height: 373,
      }),
    };
    const headerTime = {
      getAttribute: (name: string) => (name === "datetime" ? "2026-12-09T02:00:00.000Z" : null),
      getBoundingClientRect: () => ({
        top: 65,
        right: 540,
        bottom: 85,
        left: 500,
        width: 40,
        height: 20,
      }),
    };

    const root = {
      querySelectorAll: (selector: string) => {
        if (selector === "video, img") return [sideCard, landscapeVideo];
        if (selector === "time[datetime]") return [headerTime];
        return [];
      },
    } as unknown as Pick<ParentNode, "querySelectorAll">;

    const hints = collectStoryScreenHints(root, { width: 1280, height: 720 });
    expect(hints).toEqual({
      mediaUrls: ["https://cdn.example.com/v/t51/landscape_poster_123456.jpg"],
      takenAtTimestamps: [Math.floor(Date.parse("2026-12-09T02:00:00.000Z") / 1000)],
    });
  });
});
