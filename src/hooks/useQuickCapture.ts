import { notchStorage } from "../services/notchStorage.ts";
import { useState } from "react";
import {
  CAPTURE_MAX_LENGTH,
  MAX_CAPTURES,
  clipCaptureText,
  sanitizeCaptureText,
} from "../services/captureSanitizer.ts";

export { CAPTURE_MAX_LENGTH };
const NOTES_KEY = "notch_quick_captures_v1";
const DRAFT_KEY = "notch_capture_draft_v1";

interface Capture {
  id: string;
  text: string;
}

function readNotes(): Capture[] {
  try {
    const raw: unknown = JSON.parse(notchStorage.getItem(NOTES_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item): item is Capture =>
        typeof item?.id === "string" && typeof item?.text === "string")
      .map((item) => ({ id: item.id, text: sanitizeCaptureText(item.text).slice(0, CAPTURE_MAX_LENGTH) }))
      .filter((item) => item.text.length > 0)
      .slice(0, MAX_CAPTURES);
  } catch { return []; }
}

function readDraft() {
  try { return sanitizeCaptureText(notchStorage.getItem(DRAFT_KEY) ?? "").slice(0, CAPTURE_MAX_LENGTH); }
  catch { return ""; }
}

export function useQuickCapture() {
  const [notes, setNotes] = useState(readNotes);
  const [draft, setDraft] = useState(readDraft);
  const [message, setMessage] = useState("");

  const storeNotes = (next: Capture[]) => {
    try {
      const bounded = next.slice(0, MAX_CAPTURES);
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
    if (!text) return false;
    if (!storeNotes([{ id: crypto.randomUUID(), text }, ...notes])) return false;
    setMessage(clipped ? `Saved first ${CAPTURE_MAX_LENGTH} chars.` : savedMessage);
    return true;
  };

  return {
    notes, draft, message,
    edit: (text: string) => {
      setDraft(text);
      setMessage("");
      try { if (text) notchStorage.setItem(DRAFT_KEY, text); else notchStorage.removeItem(DRAFT_KEY); }
      catch { setMessage("This draft is only available while Notch is open."); }
    },
    save: () => {
      if (!addTextNote(draft, "Saved on this PC.")) return;
      setDraft("");
      try { notchStorage.removeItem(DRAFT_KEY); } catch {}
    },
    saveText: (rawText: string) => addTextNote(rawText, "Saved dropped text."),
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
