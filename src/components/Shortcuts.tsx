import { notchStorage } from "../services/notchStorage.ts";
import { createElement, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, File, FileImage, FileText, Film, Music, Archive, Code, Presentation, Sheet, X } from "lucide-react";
import "./shortcuts.css";

const key = "notch.fileShortcuts.v1";
function readPaths(): string[] {
  try {
    const saved: unknown = JSON.parse(notchStorage.getItem(key) ?? "[]");
    return Array.isArray(saved) ? saved.filter((p): p is string => typeof p === "string") : [];
  } catch { return []; }
}
const fileName = (p: string) => p.split(/[\\/]/).pop() || p;
const formats = [
  { name: "Images", icon: FileImage, extensions: /^(png|jpe?g|gif|webp|svg|avif|bmp|hei[cf]|tiff?|ico|raw)$/ },
  { name: "PDFs", icon: FileText, extensions: /^pdf$/ },
  { name: "Excel", icon: Sheet, extensions: /^(xlsx?|xls[bm]|csv|tsv|ods)$/ },
  { name: "Docs", icon: FileText, extensions: /^(docx?|docm|odt|txt|rtf|md|epub)$/ },
  { name: "Videos", icon: Film, extensions: /^(mp4|m4v|mkv|mov|webm|avi|wmv|mpe?g|flv)$/ },
  { name: "Audio", icon: Music, extensions: /^(mp3|wav|flac|aac|m4a|ogg|opus|wma)$/ },
  { name: "Slides", icon: Presentation, extensions: /^(pptx?|odp|ppsx)$/ },
  { name: "Archives", icon: Archive, extensions: /^(zip|7z|rar|tar|gz|bz2|xz)$/ },
  { name: "Code", icon: Code, extensions: /^(js|jsx|tsx?|py|rs|java|cpp|c|h|css|html|json|xml|ya?ml|dart|go|sql)$/ },
];
function format(path: string) {
  const extension = fileName(path).match(/\.([^.]+)$/)?.[1].toLowerCase() ?? "";
  return formats.find(f => f.extensions.test(extension)) ?? { name: "Other", icon: File };
}
function postFiles(files: File[]) {
  const host = (window as Window & { chrome?: { webview?: { postMessageWithAdditionalObjects(message: string, files: File[]): void } } }).chrome?.webview;
  if (!host) throw new Error("Windows file access is unavailable.");
  host.postMessageWithAdditionalObjects("shortcut-drop", files);
}
export default function Shortcuts({ initialFiles }: { initialFiles: File[] | null }) {
  const [selected, setFilter] = useState("All");
  const [newestFirst, setNewestFirst] = useState(true);
  const picker = useRef<HTMLInputElement>(null);
  const sent = useRef<File[] | null>(null);
  const [paths, setPaths] = useState(readPaths);
  const present = new Set(paths.map(p => format(p).name));
  const filters = ["All", ...[...formats.map(f => f.name), "Other"].filter(f => present.has(f))];
  const filter = present.has(selected) ? selected : "All";
  const visiblePaths = paths.filter(path => filter === "All" || format(path).name === filter);
  if (newestFirst) visiblePaths.reverse();
  const current = useRef(paths);
  const [repair, setRepair] = useState("");
  const target = useRef("");
  const [ready, setReady] = useState(false);
  const [hover, setHover] = useState(false);
  const [message, setMessage] = useState("");
  function locate(path: string) { target.current = path; setRepair(path); setMessage(""); }
  function save(next: string[]) {
    if (next.length) notchStorage.setItem(key, JSON.stringify(next));
    else notchStorage.removeItem(key);
    current.current = next;
    setPaths(next);
  }

  useEffect(() => {
    let active = true;
    const token = invoke<string>("listen_shortcut_drop");
    const listener = listen<string[]>("shortcut-drop", async ({ payload }) => {
      if (!active) return;
      const old = target.current;
      if (old && payload.length !== 1) { setMessage("Drop one replacement file."); return; }
      const errors: string[] = [];
      for (const path of payload) {
        try {
          await invoke("shortcut_file", { path, open: false });
          if (!active || (old && old !== target.current)) return;
          const next = current.current.filter(p => p !== old);
          if (!next.some(p => p.toLowerCase() === path.toLowerCase())) next.push(path);
          save(next);
          if (old) locate("");
        } catch (error) { errors.push(String(error)); }
      }
      if (active) setMessage(errors[0] ?? "");
    });
    Promise.all([token, listener]).then(() => { if (active) setReady(true); }).catch(error => { if (active) setMessage(String(error)); });
    return () => { active = false; void token.then(token => invoke("stop_shortcut_drop", { token })).catch(() => {}); void listener.then(stop => stop()).catch(() => {}); };
  }, []);

  useEffect(() => {
    if (!ready || !initialFiles?.length || sent.current === initialFiles) return;
    sent.current = initialFiles;
    try { postFiles(initialFiles); } catch (e) { setMessage(String(e)); }
  }, [ready, initialFiles]);

  async function open(path: string) {
    try { await invoke("shortcut_file", { path, open: true }); setMessage(""); }
    catch (error) { locate(path); setMessage(String(error)); }
  }

  return <section className="shortcut-page" data-volume-gesture-ignore onClick={e => e.stopPropagation()}
    onDragOver={e => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); e.stopPropagation(); setHover(true); } }}
    onDragLeave={() => setHover(false)}
    onDrop={e => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault(); e.stopPropagation(); setHover(false);
      try { postFiles(Array.from(e.dataTransfer.files)); } catch (error) { setMessage(String(error)); }
    }}>
    <div className="shortcut-toolbar"><nav aria-label="File types">{filters.map(f => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>)}</nav>
      <button type="button" aria-label="Newest shortcuts first" aria-pressed={newestFirst}
        title={newestFirst ? "Newest first · Switch to oldest first" : "Oldest first · Switch to newest first"}
        onClick={() => setNewestFirst(value => !value)}>
        {newestFirst ? <ArrowDownWideNarrow size={14}/> : <ArrowUpNarrowWide size={14}/>}
      </button>
    </div>
    {message && <p role="status">{message}</p>}
    {repair && <aside>Drop a replacement for {fileName(repair)} <button onClick={() => locate("")}>Cancel</button></aside>}
    <ul data-hover={hover}>{visiblePaths.map(path => <li key={path}>
      <button className="shortcut-open" onClick={() => void open(path)} title={path}>
        <i data-kind={format(path).name}>{createElement(format(path).icon)}</i><span><b>{fileName(path)}</b><small>{path.slice(0, path.length-fileName(path).length)}</small></span>
      </button>
      <button title="Remove shortcut" aria-label={"Remove shortcut for " + fileName(path)} onClick={() => {
        try { save(current.current.filter(p => p !== path)); if (target.current === path) locate(""); }
        catch (error) { setMessage(String(error)); }
      }}><X size={15} /></button>
    </li>)}</ul>
    {visiblePaths.length === 0 && <small className="hub-empty">{filter === "All" ? "Drop files here or onto the compact notch." : "No shortcuts in this category."}</small>}
    <footer><span>{paths.length} {paths.length === 1 ? "shortcut" : "shortcuts"}</span><button disabled={!ready} onClick={() => picker.current?.click()}>{repair ? "Locate file" : "Add shortcut"}</button></footer>
    <input hidden multiple={!repair} ref={picker} type="file" onChange={e => {
      const files = Array.from(e.target.files ?? []); e.target.value = "";
      try { if (files.length) postFiles(files); } catch (error) { setMessage(String(error)); }
    }}/>
  </section>;
}
