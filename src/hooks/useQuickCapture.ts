import { notchStorage } from "../services/notchStorage.ts";
import { useState } from "react";

export const CAPTURE_MAX_LENGTH = 1_200;
const NOTES_KEY = "notch_quick_captures_v1";
const DRAFT_KEY = "notch_capture_draft_v1";

interface Capture {
  id: string;
  text: string;
}

function readNotes(): Capture[] {
  try {
    const raw: unknown = JSON.parse(notchStorage.getItem(NOTES_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((item): item is Capture =>
      typeof item?.id === "string" && typeof item?.text === "string" && item.text.length <= CAPTURE_MAX_LENGTH) : [];
  } catch { return []; }
}

function readDraft() {
  try { return (notchStorage.getItem(DRAFT_KEY) ?? "").slice(0, CAPTURE_MAX_LENGTH); }
  catch { return ""; }
}

export function useQuickCapture() {
  const [notes, setNotes] = useState(readNotes);
  const [draft, setDraft] = useState(readDraft);
  const [message, setMessage] = useState("");

  const storeNotes = (next: Capture[]) => {
    try {
      if (next.length) notchStorage.setItem(NOTES_KEY, JSON.stringify(next));
      else notchStorage.removeItem(NOTES_KEY);
      setNotes(next);
      return true;
    } catch {
      setMessage("Could not save changes. Local storage may be full.");
      return false;
    }
  };

  const addTextNote = (rawText: string, savedMessage: string) => {
    const trimmed = rawText.trim();
    if (!trimmed) return false;
    const clipped = trimmed.length > CAPTURE_MAX_LENGTH;
    const text = clipped ? trimmed.slice(0, CAPTURE_MAX_LENGTH) : trimmed;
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
