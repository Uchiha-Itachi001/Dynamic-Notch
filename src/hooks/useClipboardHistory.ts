import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { notchStorage } from "../services/notchStorage.ts";
import { pinnedFirst, type Capture } from "./useQuickCapture.ts";

const ENABLED = "notch_clipboard_enabled";
const HISTORY = "notch_clipboard_history_v1";
const LIMIT = 40;

function readHistory(): Capture[] {
  try {
    const data: unknown = JSON.parse(notchStorage.getItem(HISTORY) ?? "[]");
    if (Array.isArray(data)) return data.filter(item =>
      typeof item?.text === "string" && item.text.length <= 4096 && typeof item.id === "string"
    ).sort(pinnedFirst).slice(0, LIMIT);
  } catch { /* Ignore invalid history. */ }
  return [];
}

export function rememberClip(items: Capture[], text: string, id: string) {
  if (!text.trim() || text.length > 4096) return items;
  const existing = items.find(item => item.text === text);
  if (existing?.pinned || (existing && existing === items[0]) || (!existing && items.length >= LIMIT && items.every(item => item.pinned))) return items;
  return [existing ?? { id, text }, ...items.filter(item => item !== existing)].sort(pinnedFirst).slice(0, LIMIT);
}

export function useClipboardHistory() {
  const [enabled, setEnabled] = useState(() => notchStorage.getItem(ENABLED) === "true");
  const [items, setItems] = useState(readHistory);
  const [error, setError] = useState("");

  useEffect(() => {
    if (items.length) notchStorage.setItem(HISTORY, JSON.stringify(items));
    else notchStorage.removeItem(HISTORY);
  }, [items]);

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer = 0;
    let since: number | null = null;
    const poll = async () => {
      try {
        const snapshot = await invoke<{ sequence: number; text: string | null }>("clipboard_snapshot", { since });
        if (stopped) return;
        since = snapshot.sequence;
        const text = snapshot.text;
        if (text) {
          const id = crypto.randomUUID();
          setItems(current => rememberClip(current, text, id));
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
  }, [enabled]);

  return {
    enabled, items, error,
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
