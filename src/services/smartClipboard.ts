import type { Capture } from "../hooks/useQuickCapture.ts";

export const clipFilters = ["Recent", "Pinned", "Code", "Text", "Files", "Screenshots", "Images", "Colors", "Links"] as const;
export type ClipFilter = typeof clipFilters[number];

export interface Clip extends Capture {
  copiedAt?: number;
  imageKey?: string;
  screenshot?: boolean;
  paths?: string[];
}

export interface ClipSnapshot {
  sequence: number;
  text?: string | null;
  imageKey?: string | null;
  paths?: string[];
  screenshot?: boolean;
  warning?: string;
}

export function clipboardImageBlob(data: ArrayBuffer | number[]): Blob {
  // Tauri's postMessage fallback sends a JSON array, which Blob would turn into text.
  const bytes = Array.isArray(data) ? new Uint8Array(data) : data;
  return new Blob([bytes], { type: "image/png" });
}

export function fromSnapshot(snapshot: ClipSnapshot, rich: boolean, id: string, copiedAt: number): Clip | null {
  const { text, imageKey, paths, screenshot } = snapshot;
  if (imageKey) return rich ? { id, text: text ?? "Image", imageKey, screenshot, copiedAt } : null;
  if (paths?.length) return rich ? { id, text: paths.map(path => path.split(/[\\/]/).pop() || path).join("\n"), paths, copiedAt } : null;
  return text?.trim() && text.length <= 4096 ? { id, text, copiedAt } : null;
}

export function parseColor(raw: string) {
  const text = raw.trim();
  const hex = /^#([a-f\d]{3}|[a-f\d]{6})$/i.exec(text);
  let channels: number[];
  if (hex) {
    const digits = hex[1].length === 3 ? hex[1].split("").map(c => c + c).join("") : hex[1];
    channels = [0, 2, 4].map(start => parseInt(digits.slice(start, start + 2), 16));
  } else {
    const rgb = /^rgb\(\s*(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})\s*\)$/i.exec(text);
    if (!rgb) return null;
    channels = rgb.slice(1).map(Number);
    if (channels.some(value => value > 255)) return null;
  }
  const [r,g,b] = channels.map(value => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return { hex: "#" + channels.map(c => c.toString(16).padStart(2, "0")).join("").toUpperCase(),
    rgb: "rgb(" + channels.join(", ") + ")", light: r * .2126 + g * .7152 + b * .0722 > .179 };
}

export function linkInfo(text: string) {
  if (!/^https?:\/\/\S+$/i.test(text.trim())) return null;
  try {
    const url = new URL(text.trim());
    const last = url.pathname.split("/").filter(Boolean).pop();
    return { host: url.host.replace(/^www\./, ""), title: last ? decodeURIComponent(last).replace(/[-_]/g, " ") : url.hostname,
      path: url.pathname + url.search + url.hash };
  } catch { return null; }
}

export function clipType(item: Clip): ClipFilter {
  if (item.imageKey) return item.screenshot ? "Screenshots" : "Images";
  if (item.paths) return "Files";
  if (parseColor(item.text)) return "Colors";
  if (linkInfo(item.text)) return "Links";
  const text = item.text.trim();
  if (/^(?:const|let|var|function|class|def|fn|pub fn|export|import|return|#include|async function|interface|type|from)\s+[\w{*<]/m.test(text)
    || /(?:=>|<\/[a-z]\w*>|[{}]\s*$|^\s*(?:if|for|while)\s*\(|^\s*[\w.]+\([^)]*\);|^\s*SELECT\s+.+\s+FROM\s+)/im.test(text)) return "Code";
  return "Text";
}

export function filterClips(clips: Clip[], filter: ClipFilter, query: string) {
  const needle = query.trim().toLocaleLowerCase();
  return clips.filter(clip => {
    const type = clipType(clip);
    if (filter === "Pinned" ? !clip.pinned : filter !== "Recent" && filter !== type) return false;
    const color = type === "Colors" ? parseColor(clip.text) : null;
    return [clip.text, type, ...clip.paths ?? [], color?.hex, color?.rgb].join(" ").toLocaleLowerCase().includes(needle);
  });
}

export function sameClip(left: Clip, right: Clip) {
  if (left.imageKey || right.imageKey) return left.imageKey === right.imageKey;
  if (left.paths || right.paths) return left.paths?.join("\0") === right.paths?.join("\0");
  return left.text === right.text;
}

export function timeAgo(copiedAt?: number, now = Date.now()) {
  if (!copiedAt) return "Saved";
  const minutes = Math.floor((now - copiedAt) / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return minutes + "m ago";
  if (minutes < 1440) return Math.floor(minutes / 60) + "h ago";
  return new Date(copiedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
