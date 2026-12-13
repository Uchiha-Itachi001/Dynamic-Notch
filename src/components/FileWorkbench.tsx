import { invoke } from "@tauri-apps/api/core";
import { useEffect, useId, useState } from "react";
import {
  Archive, ArrowUpRight, Check, ChevronDown, File, Folder, FolderOpen, ImagePlus, Share2, X,
} from "lucide-react";
import { formatFileSize, thumbnailCache } from "../services/shortcutPreview";

export type Action = "convert" | "cutout" | "zip" | "share";
type Format = "png" | "jpg" | "webp" | "pdf";
interface Result {
  preview?: string;
  width?: number;
  height?: number;
  before: number;
  after: number;
  folder?: boolean;
  path?: string;
}

const actions = [
  ["cutout", "Remove BG"], ["convert", "Convert"],
  ["share", "Share"], ["zip", "Archive"],
] as const;
const nameOf = (path: string) => path.split(/[\\/]/).pop() || path;
const imageFile = /\.(?:png|jpeg|jpg|webp|bmp|gif)$/i;
const options: Format[] = ["png", "jpg", "webp", "pdf"];

export function acceptsFile(action: Action, path: string, folder: boolean) {
  return action === "zip" || (!folder && (action === "share" || imageFile.test(path)));
}

function ToolIcon({ action }: { action: Action }) {
  const id = useId();
  return <svg className="workbench-icon" aria-hidden="true" viewBox="0 0 40 40" fill="none">
    <defs>
      <linearGradient id={id} x1="0" x2=".3" y1="0" y2="1">
        <stop stopColor="#9bdcff" />
        <stop offset="1" stopColor="#3187e9" />
      </linearGradient>
    </defs>
    <g fill={"url(#" + id + ")"} stroke="#c6e7ff" strokeOpacity=".42" strokeWidth=".8">
      {action === "cutout" && <>
        <rect x="3" y="7" width="29" height="29" rx="8" transform="rotate(-10 17 22)" fill="#387fce" />
        <rect x="7" y="5" width="30" height="29" rx="8" />
        <circle cx="16" cy="14" r="3.5" fill="#f1fbff"/>
        <path d="M7 25l6-5q2-2 4 0l5 5 5-4q2-2 4 0l6 5a8 8 0 0 1-8 8H15a8 8 0 0 1-8-8Z" fill="#c3e7ff"/>
        <path d="m17 29 10-10a3 3 0 0 1 4 0l6 6v1a8 8 0 0 1-8 8H12Z" fill="#effaff" />
        <path d="M32 1q0 7 7 7-7 0-7 7 0-7-7-7 7 0 7-7Z" fill="white" stroke="white" />
      </>}
      {action === "convert" && <>
        <rect x="3" y="3" width="34" height="34" rx="10"/>
        <path d="M10.5 15.5H29l-5.5-5.4M29.5 24.5H11l5.5 5.4" stroke="#f0faff" strokeOpacity="1" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
      </>}
      {action === "share" && <>
        <rect x="3" y="4" width="34" height="32" rx="13"/>
        <path d="M11 22v4a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-4M20 23V10m-6 6 6-6 6 6" stroke="#f0faff" strokeOpacity="1" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      </>}
      {action === "zip" && <>
        <rect x="5" y="4" width="30" height="33" rx="8"/>
        <path d="M19 4h3v33h-3Z" fill="#11549d" stroke="none" />
        <path d="M15 6h6m-1 3h6m-11 3h6m-1 3h6m-11 3h6m-1 3h6" stroke="#e9f7ff" strokeOpacity="1" strokeWidth="2.4"/>
        <path fillRule="evenodd" d="M17 24h7l1.5 6q.5 3-3 3h-4q-3.5 0-3-3Zm1.5 5h4v2h-4Z" fill="#f2fcff" />
      </>}
    </g>
  </svg>;
}

interface ModesProps {
  action: Action | null;
  path: string;
  busy: boolean;
  hover: Action | "shelf" | null;
  onSelect: (next: Action) => void;
}

export function WorkbenchModes({ action, path, busy, hover, onSelect }: ModesProps) {
  return <div className="workbench-modes" role="group" aria-label="File tools">
    {actions.map(([id, label]) => {
      const name = id === "zip" && /\.zip$/i.test(path) ? "Extract" : label;
      return <button key={id} aria-pressed={action === id} disabled={busy} onClick={() => onSelect(id)}
        data-tooltip={action === id ? "Return to files" : name + " · Click or drop a file"} data-hub-tool={id} data-hover={hover === id}>
        <ToolIcon action={id} />
        {name}
      </button>;
    })}
  </div>;
}

function Slider({ label, value, setValue, disabled, min = 10, max = 100, step = 1 }: {
  label: string;
  value: number;
  setValue: (value: number) => void;
  disabled: boolean;
  min?: number;
  max?: number;
  step?: number;
}) {
  const fill = (value - min) / (max - min) * 100 + "%";
  return <label className="workbench-slider">
    {label}
    <input type="range" aria-label={label} min={min} max={max} step={step}
      value={value} onChange={event => setValue(Number(event.target.value))} disabled={disabled}
      style={{ backgroundSize: fill + " 4px, 100% 4px" }} />
    <span>{value}{max === 100 && "%"}</span>
  </label>;
}

interface Props {
  action: Action;
  busy: boolean;
  setBusy: (value: boolean) => void;
  close: () => void;
  path: string;
  paths: string[];
  folder: boolean;
  select: (path: string) => void;
  onSaved: (path: string, folder: boolean) => void;
  dragOut: (path: string) => void;
  pick: () => void;
}

export function FileWorkbench({ action, path, paths, folder, select, onSaved, dragOut, pick, busy, setBusy, close }: Props) {
  const [format, setFormat] = useState<Format>("jpg");
  const [scale, setScale] = useState(100);
  const [quality, setQuality] = useState(82);
  const [tolerance, setTolerance] = useState(35);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const imageMode = action === "convert" || action === "cutout";
  const canProcess = !!path && acceptsFile(action, path, folder);
  const [waiting, setWaiting] = useState(imageMode && canProcess);
  const unpack = !folder && /\.zip$/i.test(path);
  const threshold = action === "cutout" ? tolerance : null;
  const saved = result?.path;
  const preview = result?.preview ?? (!saved && thumbnailCache.get(path)?.src);
  const button = action === "share" ? "Windows Share" : action === "zip" ? (unpack ? "Extract ZIP" : "Create ZIP") : "Save copy";

  useEffect(() => {
    if (!imageMode || !canProcess) return;
    setError("");
    setWaiting(true);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void invoke<Result>("hub_image", { path, format, quality, scale, tolerance: threshold, save: false })
        .then(value => { if (!cancelled) setResult(value); })
        .catch(err => { if (!cancelled) { setResult(null); setError(String(err)); } })
        .finally(() => { if (!cancelled) setWaiting(false); });
    }, 260);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [imageMode, canProcess, path, format, quality, scale, threshold]);

  async function run() {
    setBusy(true);
    setError("");
    try {
      if (action === "share") {
        await invoke("hub_share", { path });
        return;
      }
      const output = action === "zip" ? await invoke<Result>("hub_archive", { path, unpack })
        : await invoke<Result>("hub_image", { path, format, quality, scale, tolerance: threshold, save: true });
      setResult(output);
      if (output.path) onSaved(output.path, !!output.folder);
    } catch (err) { setError(String(err)); }
    finally { setBusy(false); }
  }

  function open(target: string) {
    void invoke("shortcut_file", { path: target, open: true }).catch(e => setError(String(e)));
  }
  const hint = action === "share" ? "Choose a recipient in Windows Share" :
    action === "zip" ? "Up to 2,000 items and 512 MB" :
    /\.gif$/i.test(path) ? "First frame only · Metadata removed" : "New copy beside original · Metadata removed";

  return <section className="hub-workbench" aria-label="File options">
    {!canProcess ? <div className="workbench-empty">
      <button onClick={pick}>
        {imageMode ? <ImagePlus size={28} /> : <FolderOpen size={28} />}
        {imageMode ? "Choose an image" : "Choose a file"}
      </button>
      <small>{imageMode ? "PNG, JPEG, WebP, BMP or GIF" : action === "zip" ? "Drop a file or folder to archive" : "Drop a file to share"}</small>
    </div> : <>
      <div className="workbench-preview" data-checker={action === "cutout" || format === "png" || format === "webp"}
        draggable={!!saved} data-tooltip={saved ? "Drag to copy" : undefined}
        onDragStart={event => { event.preventDefault(); if (saved) dragOut(saved); }}>
        {preview ? <img src={preview} alt="Output preview" draggable={false}/> :
          waiting ? <small>Previewing…</small> : (saved ? result?.folder : folder) ? <Folder size={36}/> :
            unpack || saved ? <Archive size={36}/> : <File size={36}/>}
      </div>
      <div className="workbench-settings">
        {saved ? <>
          <strong className="workbench-saved"><Check size={15} />Saved beside original</strong>
          <b data-tooltip={saved}>{nameOf(saved)}</b>
          <small>Drag the preview to copy it elsewhere</small>
        </> : imageMode ? <>
          {action === "convert" ? <div className="workbench-formats">
            {options.map(ext => <button key={ext} disabled={busy} aria-pressed={format === ext} onClick={() => setFormat(ext)}>
              {ext === "jpg" ? "JPEG" : ext === "webp" ? "WebP" : ext.toUpperCase()}</button>)}
          </div> : <strong>Transparent PNG</strong>}
          {action === "cutout" ? <Slider label="Sensitivity" min={1} max={120} value={tolerance} setValue={setTolerance} disabled={busy} /> :
            format === "jpg" || format === "pdf" ? <Slider label="Quality" value={quality} setValue={setQuality} disabled={busy} /> :
              <small>Lossless encoding</small>}
          <Slider label="Scale" step={5} value={scale} setValue={setScale} disabled={busy} />
        </> : action === "zip" ? <>
          <strong>{unpack ? "Extract ZIP" : "Create a ZIP archive"}</strong>
          <small>{unpack ? "Extract into a new folder beside the archive." : "Save a compressed copy beside the original."}</small>
        </> : <>
          <strong>Share with Windows</strong>
          <small>Send to a nearby device or another app.</small>
        </>}
        {result && <small className="workbench-size" aria-live="polite">
          {formatFileSize(result.before)} → {formatFileSize(result.after)}
          {result.before > result.after && <b>−{Math.round(100 - result.after / result.before * 100)}%</b>}
          {result.width && <span>{result.width} × {result.height}</span>}
        </small>}
      </div>
    </>}
    <div className="workbench-save">
      <div className="workbench-meta">
        {paths.length > 0 && <label className="workbench-source" data-tooltip={path || "Select a source file"}>
          <span>{path ? nameOf(path) : "Select a source"}</span><ChevronDown size={13}/>
          <select value={path} aria-label="Source file" disabled={busy} onChange={e => select(e.target.value)}>
            {!path && <option value="" disabled>Choose a file</option>}
            {paths.map(file => <option key={file} value={file}>{nameOf(file)} · {file}</option>)}
          </select>
        </label>}
        {canProcess && <small role="status" data-error={!!error} data-tooltip={error || undefined}>
          {error || (busy ? "Working…" : saved ? "Original file" : hint)}
        </small>}
      </div>
      {saved && <button data-tooltip="Open containing folder" aria-label="Open containing folder" onClick={() =>
        open(saved.slice(0, saved.length - nameOf(saved).length))}><FolderOpen size={16} /></button>}
      <button aria-label="Close tools" data-tooltip="Close tools" disabled={busy} onClick={close}><X size={16} /></button>
      {saved ? <button className="workbench-confirm" aria-label="Open result" data-tooltip="Open result" onClick={() => open(saved)}>
        <ArrowUpRight size={18} /></button> :
        canProcess && <button className="workbench-confirm" aria-label={button} data-tooltip={button}
          disabled={busy || waiting || (imageMode && !result)} onClick={() => void run()}>
          {action === "share" ? <Share2 size={16}/> : <Check size={18} strokeWidth={2.5}/>}
        </button>}
    </div>
  </section>;
}
