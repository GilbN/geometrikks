import data from "@/public/media/clips.json";

export type ClipChapter = { label: string; start: number };
export type ClipEntry = {
  width: number;
  height: number;
  duration: number;
  alt: string;
  chapters: ClipChapter[];
  files: { mp4: string; webm: string; poster: string };
};
export type ClipsManifest = { version: 1; clips: Record<string, ClipEntry> };

/** One take from clips.json, which the screenshot run writes next to the videos in public/media. */
export function clipEntry(stem: string, manifest: ClipsManifest = data as ClipsManifest): ClipEntry {
  const entry = manifest.clips[stem];
  if (!entry) throw new Error(`clips.json has no clip ${stem}`);
  return entry;
}

/** The index of the chapter playing at `time` seconds. */
export function chapterAt(chapters: ClipChapter[], time: number): number {
  let current = 0;
  for (const [index, chapter] of chapters.entries()) if (chapter.start <= time) current = index;
  return current;
}

export function mediaSrc(file: string): string {
  return `/media/${file}`;
}

export type SeekTarget = { src: string; currentTime: number };

/**
 * Seeks a clip, first swapping in a copy fetched whole when the server cannot serve the range. Every jump
 * shares one download, and only the latest jump moves the clip, so quick clicks never land out of order.
 */
export function blobSeeker<Clip extends SeekTarget>(
  load: () => Promise<string>,
  loaded: (clip: Clip) => Promise<void>,
): (clip: Clip, time: number, needsDownload: boolean) => Promise<boolean> {
  let swap: Promise<void> | null = null;
  let latest = 0;
  return async (clip, time, needsDownload) => {
    const ticket = ++latest;
    if (needsDownload || swap) {
      swap ??= load().then(async (url) => {
        clip.src = url;
        await loaded(clip);
      });
      try {
        await swap;
      } catch (error) {
        swap = null;
        throw error;
      }
    }
    if (ticket !== latest) return false;
    clip.currentTime = time;
    return true;
  };
}

export type ChapterJump = { label: string; shown: number; other: number | null };

/**
 * The chapter buttons for the cut on screen. A wide page shows both cuts, so it lists the desktop cut's
 * chapters and moves the phone cut along where it has the same one. Below 640 px only the phone cut
 * shows, and a chapter jump leaves the hidden desktop cut alone, so the jump never downloads it whole
 * or plays it unseen.
 */
export function chapterJumps(desktop: ClipChapter[], phone: ClipChapter[], narrow: boolean): ChapterJump[] {
  if (narrow) return phone.map((chapter) => ({ label: chapter.label, shown: chapter.start, other: null }));
  return desktop.map((chapter) => ({
    label: chapter.label,
    shown: chapter.start,
    other: phone.find((candidate) => candidate.label === chapter.label)?.start ?? null,
  }));
}
