import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ClipPair, ClipVideo } from "../components/landing/Clip";
import { Screens } from "../components/landing/Screens";
import { blobSeeker, chapterAt, chapterJumps, type ClipsManifest, clipEntry } from "../lib/clips";

const media = join(import.meta.dir, "..", "public", "media");
const manifest: ClipsManifest = JSON.parse(readFileSync(join(media, "clips.json"), "utf8"));

// The takes in tests/screenshots/plan.py that the landing page plays.
const LANDING_STEMS = ["tour-desktop", "tour-phone", "attack-desktop", "attack-phone"];

describe("clips.json", () => {
  test("every clip the landing page plays is listed with files that exist", () => {
    for (const stem of LANDING_STEMS) {
      const entry = clipEntry(stem, manifest);
      for (const file of [entry.files.mp4, entry.files.webm, entry.files.poster]) {
        expect(existsSync(join(media, file))).toBe(true);
      }
      expect(entry.duration).toBeGreaterThan(10);
      expect(entry.alt.length).toBeGreaterThan(20);
    }
  });

  test("the tour and attack clips carry their chapters in order", () => {
    for (const stem of LANDING_STEMS) {
      const { chapters } = clipEntry(stem, manifest);
      const expected = stem.startsWith("tour-") ? ["Flagged traffic", "Traffic flow", "IP inspector"] : ["Request spike"];
      expect(chapters.map((chapter) => chapter.label)).toEqual(expect.arrayContaining(expected));
      const starts = chapters.map((chapter) => chapter.start);
      expect(starts.length).toBeGreaterThanOrEqual(6);
      expect([...starts].sort((a, b) => a - b)).toEqual(starts);
    }
  });

  test("clipEntry names the missing stem", () => {
    expect(() => clipEntry("nope-desktop", manifest)).toThrow("nope-desktop");
  });

  test("the old hand-recorded map clip is gone", () => {
    expect(existsSync(join(media, "map.mp4"))).toBe(false);
    expect(existsSync(join(media, "map.webm"))).toBe(false);
  });
});

describe("chapterAt", () => {
  const chapters = [
    { label: "Overview", start: 0 },
    { label: "Map", start: 5 },
    { label: "Analytics", start: 18 },
  ];

  test("names the chapter playing at a time", () => {
    expect(chapterAt(chapters, 0)).toBe(0);
    expect(chapterAt(chapters, 4.9)).toBe(0);
    expect(chapterAt(chapters, 5)).toBe(1);
    expect(chapterAt(chapters, 60)).toBe(2);
  });
});

describe("Clip components", () => {
  test("a video lists mp4 before WebM, shows its poster and has a pause button", () => {
    const html = renderToStaticMarkup(createElement(ClipVideo, { stem: "tour-desktop" }));
    expect(html.indexOf("tour-desktop.mp4")).toBeGreaterThan(-1);
    expect(html.indexOf("tour-desktop.mp4")).toBeLessThan(html.indexOf("tour-desktop.webm"));
    expect(html).toContain('poster="/media/tour-desktop-poster.jpg"');
    expect(html).toContain("muted");
    expect(html).toContain('aria-label="Pause the tour clip, desktop"');
  });

  test("a pair with chapters renders one button per chapter", () => {
    const html = renderToStaticMarkup(
      createElement(ClipPair, { desktop: "attack-desktop", phone: "attack-phone", path: "map", chapters: true }),
    );
    for (const chapter of clipEntry("attack-desktop", manifest).chapters) {
      expect(html).toContain(`>${chapter.label}</button>`);
    }
    expect(html).toContain("attack-phone.mp4");
  });
});

describe("blobSeeker", () => {
  const fakeClip = () => ({ src: "/media/a.mp4", currentTime: 0 });
  const loaded = async () => {};

  test("two quick jumps share one download and the later one wins", async () => {
    let release: (url: string) => void = () => {};
    let loads = 0;
    const seek = blobSeeker(() => {
      loads += 1;
      return new Promise<string>((resolve) => (release = resolve));
    }, loaded);
    const clip = fakeClip();
    const first = seek(clip, 40, true);
    const second = seek(clip, 10, true);
    release("blob:clip");
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(loads).toBe(1);
    expect(clip.src).toBe("blob:clip");
    expect(clip.currentTime).toBe(10);
  });

  test("a failed download lets the next jump try again", async () => {
    let loads = 0;
    const seek = blobSeeker(async () => {
      loads += 1;
      if (loads === 1) throw new Error("offline");
      return "blob:clip";
    }, loaded);
    const clip = fakeClip();
    await expect(seek(clip, 30, true)).rejects.toThrow("offline");
    expect(await seek(clip, 30, true)).toBe(true);
    expect(loads).toBe(2);
    expect(clip.currentTime).toBe(30);
  });

  test("a jump inside what the server can seek needs no download", async () => {
    let loads = 0;
    const seek = blobSeeker(async () => {
      loads += 1;
      return "blob:clip";
    }, loaded);
    const clip = fakeClip();
    expect(await seek(clip, 3, false)).toBe(true);
    expect(loads).toBe(0);
    expect(clip.currentTime).toBe(3);
  });
});

describe("chapterJumps", () => {
  const desktop = [
    { label: "Live map", start: 0 },
    { label: "Its requests", start: 20 },
    { label: "Security", start: 40 },
  ];
  const phone = [
    { label: "Live map", start: 0 },
    { label: "Security", start: 25 },
  ];

  test("a wide page lists the desktop cut's chapters and seeks the phone cut where it has the same one", () => {
    expect(chapterJumps(desktop, phone, false)).toEqual([
      { label: "Live map", shown: 0, other: 0 },
      { label: "Its requests", shown: 20, other: null },
      { label: "Security", shown: 40, other: 25 },
    ]);
  });

  test("a phone-width page lists only the phone cut's chapters and leaves the hidden desktop cut alone", () => {
    expect(chapterJumps(desktop, phone, true)).toEqual([
      { label: "Live map", shown: 0, other: null },
      { label: "Security", shown: 25, other: null },
    ]);
  });
});

describe("The logs must flow", () => {
  const html = renderToStaticMarkup(createElement(Screens));

  test("opens on a Tour tab that plays both cuts of the tour", () => {
    expect(html.indexOf(">Tour</button>")).toBeGreaterThan(-1);
    expect(html.indexOf(">Tour</button>")).toBeLessThan(html.indexOf(">Map</button>"));
    expect(html).toContain("tour-desktop.mp4");
    expect(html).toContain("tour-phone.mp4");
  });

  test("shows the live map as screenshots, with no map clip left", () => {
    expect(html).toContain("/screenshots/live-desktop-dark.webp");
    expect(html).not.toContain("map-desktop.mp4");
  });
});
