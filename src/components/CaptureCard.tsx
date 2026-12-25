import { useState } from "react";
import { ArrowLeft, Check, Pencil, Plus } from "lucide-react";
import { CAPTURE_MAX_LENGTH, type Capture, type QuickCaptureState } from "../hooks/useQuickCapture";
import type { ClipboardHistory } from "../hooks/useClipboardHistory";
import { SharedToolShell } from "./NotchTools";
import { ShelfToolbar } from "./ShelfToolbar";
import { ClipGallery, ClipTools } from "./ClipGallery";
import "../styles/capture.css";

interface CaptureProps {
  capture: QuickCaptureState;
  expanded: boolean;
  volume: number | null;
}

interface ClipboardProps extends CaptureProps {
  clipboard: ClipboardHistory;
}

function CaptureEditor({ capture, note, onClose, onSave }: {
  capture: QuickCaptureState;
  note: Capture | null;
  onClose: () => void;
  onSave: (id: string) => void;
}) {
  const [edited, setEdited] = useState(note?.text ?? "");
  const text = note ? edited : capture.draft;
  function save() {
    if (!text.trim()) return;
    if (note) {
      if (capture.update(note.id, edited)) onSave(note.id);
    } else {
      const saved = capture.save();
      if (saved) onSave(saved.id);
    }
  }

  return <div className="capture-editor" data-volume-gesture-ignore onKeyDown={e => {
    if (e.nativeEvent.isComposing) return;
    if (e.ctrlKey && e.key === "Enter") { e.preventDefault(); save(); }
    if (e.key === "Escape") { e.stopPropagation(); onClose(); }
  }}>
    <div className="capture-edit-bar">
      <button className="shelf-action" aria-label={note ? "Cancel" : `Saved (${capture.notes.length})`} onClick={onClose}>
        <ArrowLeft size={14}/>{note ? "Cancel" : "Notes"}
      </button>
      <button className="shelf-action capture-primary" disabled={!text.trim()} onClick={save} aria-keyshortcuts="Control+Enter">
        <Check size={14}/>{note ? "Save changes" : "Save"}
      </button>
    </div>
    <div className="capture-composer">
      <textarea aria-label="Capture text" autoFocus placeholder="Write a note or paste a link…"
        value={text} maxLength={CAPTURE_MAX_LENGTH}
        onChange={e => note ? setEdited(e.target.value) : capture.edit(e.target.value)}/>
      <div className="capture-editor-info">
        <span role="status">{capture.message && !/^(Saved|Copied)/.test(capture.message) ? capture.message : "Ctrl + Enter to save"}</span>
        <span>{text.length.toLocaleString()} / {CAPTURE_MAX_LENGTH.toLocaleString()}</span>
      </div>
    </div>
  </div>;
}

function CaptureShelf({ capture, clipboard }: { capture: QuickCaptureState; clipboard: ClipboardHistory | null }) {
  const [editor, setEditor] = useState<{ note: Capture | null } | null>(null);
  const [query, setQuery] = useState("");
  const [savedId, setSavedId] = useState("");
  const history = clipboard !== null;

  if (editor) return <CaptureEditor capture={capture} note={editor.note} onClose={() => setEditor(null)}
    onSave={id => { setQuery(""); setSavedId(id); setEditor(null); }} />;

  return <>
    <ShelfToolbar query={query} onSearch={setQuery}
      placeholder={history ? "Search clipboard" : "Search notes"} searchLabel={history ? "Search clipboard" : "Search captures"}>
      {history ? <ClipTools clipboard={clipboard}/> :
        <button className="shelf-action capture-primary" aria-label="New capture" onClick={() => setEditor({ note: null })}>
          {capture.draft ? <Pencil size={13}/> : <Plus size={15}/>}{capture.draft ? "Resume draft" : "New note"}
        </button>}
    </ShelfToolbar>
    <ClipGallery query={query} savedId={savedId} capture={capture}
      clipboard={clipboard} onEdit={note => setEditor({ note })} />
  </>;
}

export function CaptureCard({ capture, expanded, volume }: CaptureProps) {
  return <SharedToolShell page="capture" expanded={expanded} volume={volume} compactText="Quick capture">
    {expanded && <CaptureShelf capture={capture} clipboard={null} />}
  </SharedToolShell>;
}

export function ClipboardCard({ capture, clipboard, expanded, volume }: ClipboardProps) {
  return <SharedToolShell page="clipboard" expanded={expanded} volume={volume} compactText="Clipboard">
    {expanded && <CaptureShelf capture={capture} clipboard={clipboard} />}
  </SharedToolShell>;
}
