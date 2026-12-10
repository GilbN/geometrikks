"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { blobSeeker, chapterAt, chapterJumps, clipEntry, mediaSrc } from "@/lib/clips";
import styles from "./Clip.module.css";
import screens from "./Screens.module.css";

export type ClipHandle = { seek(time: number): Promise<void> };

/** "tour-desktop" reads as "the tour clip, desktop" on its buttons, so two players never share a name. */
function clipName(stem: string): string {
  const cut = stem.slice(stem.lastIndexOf("-") + 1);
  return `the ${stem.slice(0, stem.lastIndexOf("-"))} clip, ${cut}`;
}

function seekable(clip: HTMLVideoElement, time: number): boolean {
  for (let index = 0; index < clip.seekable.length; index++) {
    if (clip.seekable.start(index) <= time && time <= clip.seekable.end(index)) return true;
  }
  return false;
}

type ClipVideoProps = {
  stem: string;
  className?: string;
  onTime?: (time: number) => void;
};

const PAUSE_ICON = (
  <svg viewBox="0 0 12 12" aria-hidden="true">
    <rect x="2" y="1.5" width="3" height="9" rx="1" />
    <rect x="7" y="1.5" width="3" height="9" rx="1" />
  </svg>
);
const PLAY_ICON = (
  <svg viewBox="0 0 12 12" aria-hidden="true">
    <path d="M3 1.6v8.8c0 .5.5.8.9.5l6.6-4.4c.4-.3.4-.8 0-1L3.9 1.1c-.4-.3-.9 0-.9.5Z" />
  </svg>
);

/**
 * A muted, looping clip from public/media that plays only while a quarter of it is on screen, with a
 * pause button and a progress bar. Under reduced motion it stays on its poster and shows no controls.
 */
export const ClipVideo = forwardRef<ClipHandle, ClipVideoProps>(function ClipVideo({ stem, className, onTime }, ref) {
  const entry = clipEntry(stem);
  const video = useRef<HTMLVideoElement>(null);
  const held = useRef(false);
  const reduced = useRef(false);
  const local = useRef<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [still, setStill] = useState(false);
  const [progress, setProgress] = useState(0);

  // geometrikks.dev answers a Range request with the whole file, so the browser cannot seek past what it
  // has buffered. The first jump there fetches the clip once and plays it from memory.
  const [seeker] = useState(() =>
    blobSeeker<HTMLVideoElement>(
      async () => {
        // After a failed swap the clip may still point at the broken copy; always fetch the server's.
        const source = video.current?.currentSrc;
        const response = await fetch(source && !source.startsWith("blob:") ? source : mediaSrc(entry.files.mp4));
        if (!response.ok) throw new Error(`${stem} answered ${response.status}`);
        local.current = URL.createObjectURL(await response.blob());
        return local.current;
      },
      (clip) =>
        new Promise<void>((resolve, reject) => {
          const done = () => {
            clip.removeEventListener("error", failed);
            resolve();
          };
          const failed = () => {
            clip.removeEventListener("loadedmetadata", done);
            if (local.current) URL.revokeObjectURL(local.current);
            local.current = null;
            // Back to the <source> children, so the clip keeps playing from the server.
            clip.removeAttribute("src");
            clip.load();
            reject(new Error(`${stem} could not be played from memory`));
          };
          clip.addEventListener("loadedmetadata", done, { once: true });
          clip.addEventListener("error", failed, { once: true });
        }),
    ),
  );

  useImperativeHandle(ref, () => ({
    async seek(time: number) {
      const clip = video.current;
      if (!clip) return;
      const target = Math.min(time, Math.max(0, entry.duration - 0.1));
      const moved = await seeker(clip, target, !seekable(clip, target));
      // A cut hidden at this width has no boxes; it must not play where nobody can pause it.
      if (moved && !held.current && !reduced.current && clip.getClientRects().length > 0) {
        void clip.play().catch(() => {});
      }
    },
  }));

  useEffect(
    () => () => {
      if (local.current) URL.revokeObjectURL(local.current);
    },
    [],
  );

  useEffect(() => {
    const clip = video.current;
    if (!clip) return;
    // Reduced motion can be switched on while the page is open, so the clip follows it, not just its first value.
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const follow = () => {
      reduced.current = motion.matches;
      setStill(motion.matches);
      if (motion.matches) clip.pause();
    };
    follow();
    motion.addEventListener("change", follow);
    const observer = new IntersectionObserver(
      ([seen]) => {
        if (seen.isIntersecting && !held.current && !reduced.current) void clip.play().catch(() => {});
        else clip.pause();
      },
      { threshold: 0.25 },
    );
    observer.observe(clip);
    return () => {
      motion.removeEventListener("change", follow);
      observer.disconnect();
    };
  }, []);

  const toggle = () => {
    const clip = video.current;
    if (!clip) return;
    held.current = !held.current;
    setPaused(held.current);
    if (held.current) clip.pause();
    else void clip.play().catch(() => {});
  };

  return (
    <div className={[styles.media, className].filter(Boolean).join(" ")}>
      <video
        ref={video}
        muted
        loop
        playsInline
        preload="metadata"
        poster={mediaSrc(entry.files.poster)}
        width={entry.width}
        height={entry.height}
        aria-label={entry.alt}
        onTimeUpdate={(event) => {
          const time = event.currentTarget.currentTime;
          setProgress(time / entry.duration);
          onTime?.(time);
        }}
      >
        {/* mp4 first: iPhone Safari takes the WebM when it is listed first and stalls a second in. */}
        <source src={mediaSrc(entry.files.mp4)} type="video/mp4" />
        <source src={mediaSrc(entry.files.webm)} type="video/webm" />
      </video>
      {!still && (
        <div className={styles.controls}>
          <button type="button" aria-label={`${paused ? "Play" : "Pause"} ${clipName(stem)}`} onClick={toggle}>
            {paused ? PLAY_ICON : PAUSE_ICON}
          </button>
          <div className={styles.track} aria-hidden="true">
            <i style={{ width: `${Math.round(progress * 1000) / 10}%` }} />
          </div>
        </div>
      )}
    </div>
  );
});

type ClipPairProps = {
  desktop: string;
  phone: string;
  /** The address shown in the browser frame's bar. */
  path: string;
  chapters?: boolean;
};

/** The desktop clip in a browser frame with the phone clip beside it, and chapter buttons that seek both. */
export function ClipPair({ desktop, phone, path, chapters = false }: ClipPairProps) {
  const desktopClip = useRef<ClipHandle>(null);
  const phoneClip = useRef<ClipHandle>(null);
  const marks = clipEntry(desktop).chapters;
  const phoneMarks = clipEntry(phone).chapters;
  const [current, setCurrent] = useState(0);
  // Below 640 px only the phone cut shows, so its chapters are the ones to list and follow.
  const [narrow, setNarrow] = useState(false);
  const jumps = chapterJumps(marks, phoneMarks, narrow);

  useEffect(() => {
    const query = matchMedia("(max-width: 640px)");
    const sync = () => setNarrow(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  const jump = (index: number) => {
    const { shown, other } = jumps[index];
    const [visible, hidden] = narrow ? [phoneClip, desktopClip] : [desktopClip, phoneClip];
    visible.current?.seek(shown).catch(() => {});
    if (other !== null) hidden.current?.seek(other).catch(() => {});
    setCurrent(index);
  };

  return (
    <div className={styles.block}>
      <div className={screens.frame}>
        <div className={screens.bar}>
          <i />
          <i />
          <i />
          <span>geometrikks.home.lan/{path}</span>
        </div>
        <div className={`${screens.clip} ${styles.pair}`}>
          <ClipVideo
            ref={desktopClip}
            stem={desktop}
            className={styles.desktop}
            onTime={(time) => !narrow && setCurrent(chapterAt(marks, time))}
          />
          <ClipVideo
            ref={phoneClip}
            stem={phone}
            className={styles.phone}
            onTime={(time) => narrow && setCurrent(chapterAt(phoneMarks, time))}
          />
        </div>
      </div>
      {chapters && (
        <ul className={styles.chapters} aria-label="Chapters">
          {jumps.map((mark, index) => (
            <li key={mark.label}>
              <button type="button" aria-current={index === current ? "true" : undefined} onClick={() => jump(index)}>
                {mark.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Both cuts side by side without a frame of their own, for a place that draws one, such as a carousel panel. */
export function ClipCuts({ desktop, phone }: { desktop: string; phone: string }) {
  return (
    <div className={`${screens.clip} ${styles.pair}`}>
      <ClipVideo stem={desktop} className={styles.desktop} />
      <ClipVideo stem={phone} className={styles.phone} />
    </div>
  );
}

/** The hero's clip: the desktop cut in a browser frame with the phone cut over its lower right corner. */
export function ClipHero({ desktop, phone, path }: Omit<ClipPairProps, "chapters">) {
  return (
    <div className={styles.hero}>
      <div className={`${screens.frame} ${styles.heroFrame}`}>
        <div className={screens.bar}>
          <i />
          <i />
          <i />
          <span>geometrikks.home.lan/{path}</span>
        </div>
        <div className={styles.heroBody}>
          <ClipVideo stem={desktop} className={styles.heroDesktop} />
          <ClipVideo stem={phone} className={`${styles.phone} ${styles.heroPhone}`} />
        </div>
      </div>
    </div>
  );
}
