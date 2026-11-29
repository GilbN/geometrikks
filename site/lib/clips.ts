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
