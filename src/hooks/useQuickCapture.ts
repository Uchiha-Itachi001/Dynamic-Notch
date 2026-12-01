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
    const raw: unknown = JSON.parse(localStorage.getItem(NOTES_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((item): item is Capture =>
      typeof item?.id === "string" && typeof item?.text === "string" && item.text.length <= CAPTURE_MAX_LENGTH) : [];
  } catch { return []; }
}

function readDraft() {
  try { return (localStorage.getItem(DRAFT_KEY) ?? "").slice(0, CAPTURE_MAX_LENGTH); }
  catch { return ""; }
}

export function useQuickCapture() {
  const [notes, setNotes] = useState(readNotes);
  const [draft, setDraft] = useState(readDraft);
  const [message, setMessage] = useState("");
  const [undo, setUndo] = useState<{ note: Capture; index: number } | null>(null);

  const storeNotes = (next: Capture[]) => {
    try {
      localStorage.setItem(NOTES_KEY, JSON.stringify(next));
      setNotes(next);
      return true;
    } catch {
      setMessage("Could not save changes. Local storage may be full.");
      return false;
    }
  };

  return {
    notes, draft, message, canUndo: undo !== null,
    edit: (text: string) => {
      setDraft(text);
      setMessage("");
      try { localStorage.setItem(DRAFT_KEY, text); }
      catch { setMessage("This draft is only available while Notch is open."); }
    },
    save: () => {
      const text = draft.trim();
      if (!text) return;
      if (!storeNotes([{ id: crypto.randomUUID(), text }, ...notes])) return;
      setDraft("");
      setMessage("Saved on this PC.");
      try { localStorage.removeItem(DRAFT_KEY); } catch {}
    },
    copy: async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setMessage("Copied.");
      } catch { setMessage("Could not copy. You can select the text to copy it."); }
    },
    remove: (id: string) => {
      const index = notes.findIndex((note) => note.id === id);
      if (index < 0 || !storeNotes(notes.filter((note) => note.id !== id))) return;
      setUndo({ note: notes[index], index });
      setMessage("Capture removed.");
    },
    undoRemove: () => {
      if (!undo) return;
      const next = notes.slice();
      next.splice(undo.index, 0, undo.note);
      if (storeNotes(next)) {
        setUndo(null);
        setMessage("Capture restored.");
      }
    },
  };
}

export type QuickCaptureState = ReturnType<typeof useQuickCapture>;
