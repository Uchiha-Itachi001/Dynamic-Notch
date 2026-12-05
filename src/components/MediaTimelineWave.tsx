import { useLayoutEffect, useRef } from "react";

const WIDTH = 120;
const HEIGHT = 16;
const PERIOD_MS = 1500;
const FRAME_INTERVALS = 75;
const SETTLE_MS = 210;
const bands = [
  ["haze", "swell", -600],
  ["back", "swell", 0],
  ["middle", "swell", -410],
  ["highlight", "ripples", -630],
  ["front", "ripples", -180],
] as const;

type Profile = typeof bands[number][1];
let profiles: Record<Profile, Keyframe[]> | undefined;

function createWaveFrames(spacing: number, origin: number, taper: number, segmentWidth: number): Keyframe[] {
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const handle = segmentWidth / 3;

  return Array.from({ length: FRAME_INTERVALS + 1 }, (_, index) => {
    const phase = (index % FRAME_INTERVALS) / FRAME_INTERVALS;
    const depth = (x: number) => {
      const fraction = x / WIDTH;
      const envelope = Math.sin(Math.PI * fraction) ** taper;
      const angle = 2 * Math.PI * ((fraction - origin) / spacing - phase);
      const crest = ((1 + Math.cos(angle)) / 2) ** 1.6;
      return HEIGHT - envelope * (0.5 + 14.85 * crest);
    };
    const slope = (x: number) => x === 0 || x === WIDTH ? 0 : (depth(x + 0.01) - depth(x - 0.01)) / 0.02;
    let path = `M0 ${HEIGHT}`;

    // Match the tangent on both sides of each segment to keep the contour smooth.
    for (let start = 0; start < WIDTH; start += segmentWidth) {
      const end = start + segmentWidth;
      path += ` C${start + handle} ${round(depth(start) + handle * slope(start))}`
        + ` ${end - handle} ${round(depth(end) - handle * slope(end))} ${end} ${round(depth(end))}`;
    }
    return { d: `path("${path} Z")` };
  });
}

function setPlayback(animations: readonly Animation[], playing: boolean) {
  for (const animation of animations) {
    if (playing) {
      animation.updatePlaybackRate(1);
      animation.play();
    } else {
      const time = animation.currentTime;
      animation.pause();
      if (time !== null) animation.currentTime = time;
    }
  }
}

export function MediaTimelineWave({ playing }: { playing: boolean }) {
  const wave = useRef<SVGSVGElement>(null);
  const syncPlaying = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const svg = wave.current;
    if (!svg) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let animations: Animation[] = [];
    let settleFrame = 0;

    const clear = () => {
      cancelAnimationFrame(settleFrame);
      for (const animation of animations) animation.cancel();
      animations = [];
    };
    const syncPlayback = (easeToStop = false) => {
      cancelAnimationFrame(settleFrame);
      const visible = !document.hidden;
      const isPlaying = visible && svg.dataset.playing === "true";
      if (isPlaying || !easeToStop || !visible || !animations.some((animation) => animation.playState === "running")) {
        setPlayback(animations, isPlaying);
        return;
      }

      // Keep the crests traveling as the CSS transition flattens them.
      const startedAt = performance.now();
      const ease = (now: number) => {
        const remaining = 1 - Math.max(0, now - startedAt) / SETTLE_MS;
        if (remaining <= 0 || document.hidden) {
          setPlayback(animations, false);
          return;
        }
        for (const animation of animations) animation.updatePlaybackRate(remaining ** 2);
        settleFrame = requestAnimationFrame(ease);
      };
      settleFrame = requestAnimationFrame(ease);
    };
    const configure = () => {
      clear();
      if (reducedMotion.matches) return;

      // Sample a periodic curve once. The browser interpolates the narrow intervals during playback.
      const keyframes = profiles ??= {
        swell: createWaveFrames(0.72, 0.14, 1.65, 15),
        ripples: createWaveFrames(0.56, 0.2, 1.45, 12),
      };
      const paths = svg.querySelectorAll("path");
      animations = bands.map(([, profile, delay], index) =>
        paths[index].animate(keyframes[profile], { duration: PERIOD_MS, iterations: Infinity, delay }));
      syncPlayback();
    };
    const onVisibilityChange = () => syncPlayback();

    syncPlaying.current = () => syncPlayback(true);
    configure();
    reducedMotion.addEventListener("change", configure);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      syncPlaying.current = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      reducedMotion.removeEventListener("change", configure);
      clear();
    };
  }, []);

  useLayoutEffect(() => syncPlaying.current?.(), [playing]);

  return (
    <svg ref={wave} className="notch-scrubber-wave" viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="none" data-playing={playing} aria-hidden="true" focusable="false">
      <g>
        {bands.map(([name]) => <path key={name} className={`notch-scrubber-wave-${name}`} />)}
      </g>
    </svg>
  );
}
