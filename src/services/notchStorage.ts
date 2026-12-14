import { invoke, isTauri } from "@tauri-apps/api/core";

const values = new Map<string, string>();
// These defaults are written by mount effects. Omit them from the disk file.
const defaults: Record<string, string> = {
  notch_expand_on_hover: "true",
  notch_peek_key: "Shift",
  notch_media_background: "cover",
  notch_focus_timer_v1: JSON.stringify({ phase: "idle", minutes: 25 }),
  notch_clipboard_rich_v1: "true",
};
const pending = new Map<string, string | null>();
let native = false;
let writing = false;

async function flush() {
  if (writing || !pending.size) return;
  writing = true;
  try {
    while (pending.size) {
      const batch = new Map(pending);
      pending.clear();
      try {
        await invoke("update_notch_data", { changes: Object.fromEntries(batch) });
      } catch (error) {
        for (const [key, value] of batch) if (!pending.has(key)) pending.set(key, value);
        window.dispatchEvent(new CustomEvent("notch-storage-error", { detail: String(error) }));
        return;
      }
    }
    window.dispatchEvent(new Event("notch-storage-saved"));
  } finally { writing = false; }
}

function change(key: string, value: string | null) {
  if (!native) {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return;
  }
  if (defaults[key] === value) value = null;
  if ((values.get(key) ?? null) === value && !pending.has(key)) return;
  if (value === null) values.delete(key);
  else values.set(key, value);
  pending.set(key, value);
  queueMicrotask(flush);
}

export const notchStorage = {
  getItem(key: string) { return native ? values.get(key) ?? null : localStorage.getItem(key); },
  setItem(key: string, value: string) { change(key, value); },
  removeItem(key: string) { change(key, null); },
  hasPendingWrites() { return writing || pending.size > 0; },
  retry: flush,
};

export async function initializeStorage() {
  if (!isTauri()) return;
  const legacy: Record<string, string> = {};
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("notch_") || key === "notch.fileShortcuts.v1") legacy[key] = localStorage.getItem(key)!;
  }
  const saved = await invoke<Record<string, string>>("load_notch_data", { legacy });
  for (const [key, value] of Object.entries(saved)) values.set(key, value);
  for (const key of Object.keys(legacy)) localStorage.removeItem(key);
  native = true;
}
