import { notchStorage } from "../services/notchStorage.ts";
import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  CAPTURE_MAX_LENGTH,
  MAX_CAPTURES,
  clipCaptureText,
  sanitizeCaptureText,
} from "../services/captureSanitizer.ts";

export { CAPTURE_MAX_LENGTH };
const NOTES_KEY = "notch_quick_captures_v1";
const DRAFT_KEY = "notch_capture_draft_v1";
const DRAFT_RECOVERY_KEY = "notch.captureDraftRecovery.v1";
const DRAFT_WRITE_DELAY_MS = 350;
const DRAFT_MAX_DELAY_MS = 1_400;

export interface Capture {
  updatedAt?: number;
  pinned?: boolean;
  id: string;
  text: string;
}

interface DraftRecovery {
  text: string;
  savedId?: string;
}

export function pinnedFirst(a: Capture, b: Capture) {
  return Number(!!b.pinned) - Number(!!a.pinned);
}

function readNotes(): Capture[] {
  try {
    const raw: unknown = JSON.parse(notchStorage.getItem(NOTES_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item): item is Capture =>
        typeof item?.id === "string" && typeof item?.text === "string")
      .map((item) => ({ id: item.id, pinned: item.pinned === true,
        updatedAt: typeof item.updatedAt === "number" && Number.isFinite(new Date(item.updatedAt).getTime()) ? item.updatedAt : undefined,
        text: sanitizeCaptureText(item.text).slice(0, CAPTURE_MAX_LENGTH) }))
      .filter((item) => item.text.length > 0)
      .sort(pinnedFirst).slice(0, MAX_CAPTURES);
  } catch { return []; }
}

function readRecoveryRecord() {
  try { return localStorage.getItem(DRAFT_RECOVERY_KEY); }
  catch { return null; }
}

function recoverDraft(record: string | null) {
  if (record === null) return null;
  try {
    const recovery = JSON.parse(record) as Partial<DraftRecovery> | null;
    if (typeof recovery?.text !== "string") return null;
    if (recovery.savedId && readNotes().some((note) => note.id === recovery.savedId)) return "";
    return recovery.text;
  } catch { return null; }
}

function readDraft() {
  try {
    const recovery = isTauri() ? recoverDraft(readRecoveryRecord()) : null;
    return sanitizeCaptureText(recovery ?? notchStorage.getItem(DRAFT_KEY) ?? "").slice(0, CAPTURE_MAX_LENGTH);
  }
  catch { return ""; }
}

export function useQuickCapture() {
  const [notes, setNotes] = useState(readNotes);
  const [draft, setDraft] = useState(readDraft);
  const [message, setMessage] = useState("");
  const pendingDraft = useRef<{ text: string; record: string | null } | null>(null);
  const writtenRecord = useRef<string | null>(null);
  const firstEdit = useRef<number | null>(null);
  const draftTimer = useRef<number | undefined>(undefined);

  const flushDraft = useCallback(() => {
    window.clearTimeout(draftTimer.current);
    draftTimer.current = undefined;
    firstEdit.current = null;
    const pending = pendingDraft.current;
    if (!pending) return;
    try {
      if (pending.text) notchStorage.setItem(DRAFT_KEY, pending.text);
      else notchStorage.removeItem(DRAFT_KEY);
      writtenRecord.current = pending.record;
      pendingDraft.current = null;
    } catch {
      setMessage("This draft is only available while Notch is open.");
    }
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    const clearRecovery = () => {
      if (pendingDraft.current !== null || writtenRecord.current === null
        || readRecoveryRecord() !== writtenRecord.current) return;
      try {
        localStorage.removeItem(DRAFT_RECOVERY_KEY);
        writtenRecord.current = null;
      } catch {}
    };
    const flushWhenHidden = () => {
      if (document.hidden) flushDraft();
    };
    window.addEventListener("notch-storage-saved", clearRecovery);
    window.addEventListener("pagehide", flushDraft);
    document.addEventListener("visibilitychange", flushWhenHidden);

    const record = readRecoveryRecord();
    const recovery = recoverDraft(record);
    if (recovery !== null) {
      if (recovery === (notchStorage.getItem(DRAFT_KEY) ?? "")) {
        writtenRecord.current = record;
        if (!notchStorage.hasPendingWrites()) clearRecovery();
      } else {
        pendingDraft.current = { text: recovery, record };
        flushDraft();
      }
    }

    return () => {
      window.removeEventListener("notch-storage-saved", clearRecovery);
      window.removeEventListener("pagehide", flushDraft);
      document.removeEventListener("visibilitychange", flushWhenHidden);
      flushDraft();
    };
  }, [flushDraft]);

  const writeDraft = (text: string, saved?: Capture) => {
    pendingDraft.current = { text, record: null };
    if (!isTauri()) {
      flushDraft();
      return;
    }
    const record = JSON.stringify({ text: saved?.text ?? text, savedId: saved?.id } satisfies DraftRecovery);
    // Keep the latest draft recoverable even if the WebView closes before IPC finishes.
    try {
      localStorage.setItem(DRAFT_RECOVERY_KEY, record);
      pendingDraft.current.record = record;
    } catch {
      flushDraft();
      return;
    }
    if (saved) {
      flushDraft();
      return;
    }
    window.clearTimeout(draftTimer.current);
    const now = performance.now();
    firstEdit.current ??= now;
    draftTimer.current = window.setTimeout(flushDraft,
      Math.min(DRAFT_WRITE_DELAY_MS, DRAFT_MAX_DELAY_MS - (now - firstEdit.current)));
  };

  const storeNotes = (next: Capture[]) => {
    try {
      const bounded = next.sort(pinnedFirst).slice(0, MAX_CAPTURES);
      if (bounded.length) notchStorage.setItem(NOTES_KEY, JSON.stringify(bounded));
      else notchStorage.removeItem(NOTES_KEY);
      setNotes(bounded);
      return true;
    } catch {
      setMessage("Could not save changes. Local storage may be full.");
      return false;
    }
  };

  const addTextNote = (rawText: string, savedMessage: string) => {
    const { text, clipped } = clipCaptureText(rawText);
    if (!text) return null;
    if (notes.length >= MAX_CAPTURES && notes.every(note => note.pinned)) {
      setMessage("Unpin or delete a capture to make room.");
      return null;
    }
    const capture = { id: crypto.randomUUID(), text, updatedAt: Date.now() };
    if (!storeNotes([capture, ...notes])) return null;
    setMessage(clipped ? `Saved first ${CAPTURE_MAX_LENGTH} chars.` : savedMessage);
    return capture;
  };

  return {
    notes, draft, message,
    edit: (text: string) => {
      setDraft(text);
      setMessage("");
      writeDraft(text);
    },
    save: () => {
      const saved = addTextNote(draft, "Saved on this PC.");
      if (!saved) return;
      setDraft("");
      writeDraft("", saved);
      return saved;
    },
    pin: (id: string) => storeNotes(notes.map(note => note.id === id ? { ...note, pinned: !note.pinned } : note)),
    update: (id: string, raw: string) => {
      const { text } = clipCaptureText(raw);
      return !!text && storeNotes(notes.map(note => note.id === id ? { ...note, text, updatedAt: Date.now() } : note));
    },
    saveText: (rawText: string) => Boolean(addTextNote(rawText, "Saved dropped text.")),
    copy: async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setMessage("Copied.");
        return true;
      } catch {
        setMessage("Could not copy. You can select the text to copy it.");
        return false;
      }
    },
    remove: (id: string) => {
      if (!notes.some((note) => note.id === id)) return;
      if (storeNotes(notes.filter((note) => note.id !== id))) {
        setMessage("");
      }
    },
  };
}

export type QuickCaptureState = ReturnType<typeof useQuickCapture>;
