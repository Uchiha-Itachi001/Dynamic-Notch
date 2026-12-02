export interface FilePreviewPayload {
  kind: "image" | "text" | "binary";
  src: string | null;
  text: string | null;
  truncated: boolean;
  sizeBytes: number;
  modifiedMs: number | null;
  extension: string;
}

export interface ThumbCacheEntry {
  src: string | null;
  size: number;
}

export interface ThumbnailCache {
  get: (path: string) => ThumbCacheEntry | undefined;
  set: (path: string, src: string | null, size?: number) => void;
  invalidate: (path: string) => void;
  clear: () => void;
}

export function createThumbnailCache(maxEntries = 64, maxBytes = 4 * 1024 * 1024): ThumbnailCache {
  const entries = new Map<string, { src: string | null; size: number; bytes: number }>();
  let totalBytes = 0;

  function remove(path: string) {
    const existing = entries.get(path);
    if (!existing) return;
    totalBytes -= existing.bytes;
    entries.delete(path);
  }

  return {
    get(path: string) {
      const existing = entries.get(path);
      if (!existing) return undefined;
      entries.delete(path);
      entries.set(path, existing);
      return { src: existing.src, size: existing.size };
    },
    set(path: string, src: string | null, size = 96) {
      remove(path);
      const bytes = src ? src.length : 0;
      if (bytes > maxBytes) return;
      entries.set(path, { src, size, bytes });
      totalBytes += bytes;
      while (entries.size > maxEntries || totalBytes > maxBytes) {
        const oldestKey = entries.keys().next().value;
        if (oldestKey === undefined) break;
        remove(oldestKey);
      }
    },
    invalidate: remove,
    clear() {
      entries.clear();
      totalBytes = 0;
    },
  };
}

export interface ThumbnailQueue {
  load: (path: string, size?: number) => Promise<string | null>;
  cancel: (path: string, size?: number) => boolean;
}

interface QueuedTask {
  key: string;
  path: string;
  size: number;
  resolve: (src: string | null) => void;
}

export function createThumbnailQueue(
  loader: (path: string, size: number) => Promise<string | null>,
  concurrency = 3,
): ThumbnailQueue {
  let active = 0;
  const inflight = new Map<string, Promise<string | null>>();
  const queue: QueuedTask[] = [];

  function drain() {
    while (active < concurrency && queue.length > 0) {
      const next = queue.shift();
      if (!next) break;
      active += 1;
      loader(next.path, next.size)
        .then(
          (src) => next.resolve(src),
          () => next.resolve(null),
        )
        .finally(() => {
          active -= 1;
          inflight.delete(next.key);
          drain();
        });
    }
  }

  return {
    load(path: string, size = 96) {
      const key = `${size}:${path}`;
      const existing = inflight.get(key);
      if (existing) return existing;
      const promise = new Promise<string | null>((resolve) => {
        queue.push({ key, path, size, resolve });
      });
      inflight.set(key, promise);
      drain();
      return promise;
    },
    cancel(path: string, size = 96) {
      const key = `${size}:${path}`;
      const idx = queue.findIndex((item) => item.key === key);
      if (idx === -1) return false;
      const [removed] = queue.splice(idx, 1);
      inflight.delete(key);
      removed.resolve(null);
      return true;
    },
  };
}

export const thumbnailCache = createThumbnailCache(64, 6 * 1024 * 1024);

const aspectEntries = new Map<string, number>();

export function clampAspectRatio(width: number, height: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return 1.25;
  return Math.min(1.85, Math.max(0.68, width / height));
}

export function getCachedAspectRatio(path: string): number | undefined {
  return aspectEntries.get(path);
}

export function setCachedAspectRatio(path: string, width: number, height: number) {
  const ratio = clampAspectRatio(width, height);
  if (aspectEntries.has(path)) aspectEntries.delete(path);
  aspectEntries.set(path, ratio);
  while (aspectEntries.size > 128) {
    const oldest = aspectEntries.keys().next().value;
    if (oldest === undefined) break;
    aspectEntries.delete(oldest);
  }
}

export function invalidateCachedAspectRatio(path: string) {
  aspectEntries.delete(path);
}

const DEFAULT_MASONRY_PREVIEW_HEIGHT: Record<string, number> = {
  PDFs: 102,
  Docs: 100,
  Images: 84,
  Excel: 74,
  Slides: 76,
  Videos: 76,
  Code: 60,
  Audio: 60,
  Archives: 60,
  Other: 60,
};

export function estimateMasonryCardHeight(category: string, aspectRatio?: number): number {
  const previewHeight = aspectRatio
    ? Math.round(Math.min(126, Math.max(50, 124 / aspectRatio)))
    : (DEFAULT_MASONRY_PREVIEW_HEIGHT[category] ?? 68);
  return previewHeight + 28;
}

export function distributeMasonryColumns<T>(
  items: readonly T[],
  columnCount: number,
  getHeight: (item: T) => number,
): T[][] {
  const count = Math.max(1, Math.floor(columnCount));
  const columns: T[][] = Array.from({ length: count }, () => []);
  const heights = new Array<number>(count).fill(0);

  for (const item of items) {
    let shortest = 0;
    for (let i = 1; i < count; i += 1) {
      if (heights[i] < heights[shortest]) shortest = i;
    }
    columns[shortest].push(item);
    heights[shortest] += getHeight(item);
  }
  return columns;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return `${value.toFixed(1)} ${units[unitIdx]}`;
}

export function formatPreviewDate(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "";
  try {
    return new Date(ms).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  } catch {
    return "";
  }
}

export interface TapDispatcher {
  tap: (path: string, detail?: number) => void;
  cancel: (path?: string) => void;
}

export function createTapDispatcher(
  onSingleTap: (path: string) => void,
  onDoubleTap: (path: string) => void,
  delayMs = 350,
): TapDispatcher {
  let pendingPath: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function clear() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pendingPath = null;
  }

  return {
    tap(path: string, detail = 1) {
      if (detail === 0) {
        clear();
        onSingleTap(path);
        return;
      }
      if ((pendingPath === path && timer !== null) || detail >= 2) {
        clear();
        onDoubleTap(path);
        return;
      }
      clear();
      pendingPath = path;
      timer = setTimeout(() => {
        const target = pendingPath;
        timer = null;
        pendingPath = null;
        if (target !== null) onSingleTap(target);
      }, delayMs);
    },
    cancel(path?: string) {
      if (path !== undefined && pendingPath !== path) return;
      clear();
    },
  };
}

export function stepPreviewIndex(currentIndex: number, delta: -1 | 1, count: number): number {
  if (count <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= count) return 0;
  return (currentIndex + delta + count) % count;
}
