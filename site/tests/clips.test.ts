import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ClipPair, ClipVideo } from "../components/landing/Clip";
import { chapterAt, type ClipsManifest, clipEntry } from "../lib/clips";

const media = join(import.meta.dir, "..", "public", "media");
const manifest: ClipsManifest = JSON.parse(readFileSync(join(media, "clips.json"), "utf8"));

// The takes in tests/screenshots/plan.py that the landing page plays.
const LANDING_STEMS = ["tour-desktop", "tour-phone", "attack-desktop", "attack-phone", "map-desktop"];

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
    for (const stem of ["tour-desktop", "attack-desktop"]) {
      const starts = clipEntry(stem, manifest).chapters.map((chapter) => chapter.start);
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
    expect(html).toContain('aria-label="Pause"');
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
