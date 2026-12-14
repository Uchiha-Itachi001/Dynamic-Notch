import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { notchStorage } from "../services/notchStorage.ts";
import { fromSnapshot, sameClip, type Clip, type ClipSnapshot } from "../services/smartClipboard.ts";
import { pinnedFirst } from "./useQuickCapture.ts";

const RICH = "notch_clipboard_rich_v1";
const ENABLED = "notch_clipboard_enabled";
const HISTORY = "notch_clipboard_history_v1";
const LIMIT = 40;

function readHistory(): Clip[] {
  try {
    const data: unknown = JSON.parse(notchStorage.getItem(HISTORY) ?? "[]");
    if (Array.isArray(data)) return data.filter(item =>
      typeof item?.text === "string" && item.text.length <= (item.paths ? 131104 : 4096) && typeof item.id === "string"
        && (!item.imageKey || /^[a-f0-9]{16}$/.test(item.imageKey))
        && (!item.paths || (Array.isArray(item.paths) && item.paths.every((path: unknown) => typeof path === "string")))
    ).sort(pinnedFirst).slice(0, LIMIT);
  } catch { /* Ignore invalid history. */ }
  return [];
}

export function resolveRichEnabled(stored: string | null | undefined): boolean {
  return stored !== "false";
}

export function rememberClip(items: Clip[], text: string, id: string) {
  return mergeClip(items, fromSnapshot({ sequence: 0, text }, false, id, Date.now()));
}

function mergeClip(items: Clip[], incoming: Clip | null) {
  if (!incoming) return items;
  const existing = items.find(item => sameClip(item, incoming));
  if (existing?.pinned || (!existing && items.length >= LIMIT && items.every(item => item.pinned))) return items;
  const next = existing ? { ...existing, copiedAt: incoming.copiedAt } : incoming;
  return [next, ...items.filter(item => item !== existing)].sort(pinnedFirst).slice(0, LIMIT);
}

export function useClipboardHistory() {
  const [enabled, setEnabled] = useState(() => notchStorage.getItem(ENABLED) === "true");
  const [rich, setRich] = useState(() => resolveRichEnabled(notchStorage.getItem(RICH)));
  const [items, setItems] = useState(readHistory);
  const full = items.length >= LIMIT && items.every(item => item.pinned);
  const [error, setError] = useState("");

  useEffect(() => {
    if (items.length) notchStorage.setItem(HISTORY, JSON.stringify(items));
    else notchStorage.removeItem(HISTORY);
  }, [items]);

  useEffect(() => {
    if (!enabled || full) return;
    let stopped = false;
    let timer = 0;
    let since: number | null = null;
    const poll = async () => {
      try {
        const snapshot = await invoke<ClipSnapshot>("clipboard_snapshot", { since, rich });
        if (stopped) return;
        since = snapshot.sequence;
        if (snapshot.warning) setError(snapshot.warning);
        else if (snapshot.text || snapshot.paths?.length || snapshot.imageKey) {
          const item = fromSnapshot(snapshot, rich, crypto.randomUUID(), Date.now());
          setError("");
          setItems(current => mergeClip(current, item));
        }
      } catch {
        if (!stopped) {
          notchStorage.removeItem(ENABLED);
          setEnabled(false);
          setError("Windows clipboard unavailable.");
        }
        return;
      }
      if (!stopped) timer = window.setTimeout(poll, 650);
    };
    void poll();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [enabled, rich, full]);

  return {
    enabled, rich, items, error: full ? "Unpin a clip to resume history." : error,
    toggleRich() {
      if (rich) notchStorage.setItem(RICH, "false");
      else notchStorage.setItem(RICH, "true");
      setRich(!rich);
      setError("");
    },
    toggle() {
      if (enabled) notchStorage.removeItem(ENABLED);
      else notchStorage.setItem(ENABLED, "true");
      setEnabled(!enabled);
      setError("");
    },
    pin: (id: string) => setItems(list => list.map(item => item.id === id ? { ...item, pinned: !item.pinned } : item).sort(pinnedFirst)),
    remove: (id: string) => setItems(list => list.filter(item => item.id !== id)),
    clear: () => setItems(list => list.filter(item => item.pinned)),
  };
}

export type ClipboardHistory = ReturnType<typeof useClipboardHistory>;
