import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type WheelEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, Check, ChevronLeft, ChevronRight, ClipboardList, Images, Pause, Play, NotebookPen, Pencil, Search, Code2, Copy, File, Globe, Image, Palette, Pin, Scan, Trash2, Type } from "lucide-react";
import type { QuickCaptureState } from "../hooks/useQuickCapture";
import type { ClipboardHistory } from "../hooks/useClipboardHistory";
import "../styles/clip-gallery.css";
import { clipboardImageBlob, clipFilters, clipType, filterClips, linkInfo, parseColor, timeAgo, type Clip, type ClipFilter } from "../services/smartClipboard";

const icons = { Files: File, Colors: Palette, Screenshots: Scan, Text: Type, Code: Code2, Links: Globe, Images: Image, Recent: Copy, Pinned: Pin };

function CodePreview({ text }: { text: string }) {
  const tokens = text.split(/(\/\/[^\n]*|"[^"\n]*"|'[^'\n]*'|\b(?:let|const|var|import|from|def|fn|class|function|export|if|else|for|return|true|false|null|async|await|select|where|type|interface)\b|\b\d+\b)/gi);
  return <code>{tokens.map((token, i) => i % 2 === 0 ? token :
    <span key={i} className={token.startsWith("//") ? "clip-comment" : /^['"]/.test(token) ? "clip-string" : /^\d/.test(token) ? "clip-number" : "clip-keyword"}>{token}</span>)}</code>;
}

function ClipImage({ imageKey, detail = false }: { imageKey: string; detail?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState("");
  useEffect(() => {
    let disposed = false;
    let url = "";
    const load = () => {
      void invoke<ArrayBuffer | number[]>("clipboard_image", { key: imageKey, thumbnail: !detail }).then(data => {
        if (disposed) return;
        url = URL.createObjectURL(clipboardImageBlob(data));
        setSrc(url);
      }).catch(() => { if (!disposed) setSrc("missing"); });
    };
    if (detail) {
      load();
      return () => { disposed = true; if (url) URL.revokeObjectURL(url); };
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      load();
    });
    if (ref.current) observer.observe(ref.current);
    return () => { disposed = true; observer.disconnect(); if (url) URL.revokeObjectURL(url); };
  }, [imageKey, detail]);
  return <span className="clip-image" ref={ref}>{src === "missing" ? "Image unavailable" :
    src ? <img src={src} alt="" draggable={false} onError={() => setSrc("missing")} /> : <Image size={20} />}</span>;
}

function Visual({ item, detail = false }: { item: Clip; detail?: boolean }) {
  const type = clipType(item);
  if (item.imageKey) return <ClipImage imageKey={item.imageKey} detail={detail} />;
  if (item.paths) return <span className="clip-files">{item.paths.map(path =>
    <span key={path}><File size={16}/>{detail ? path : path.split(/[\\/]/).pop()}</span>)}</span>;
  if (type === "Code") return <CodePreview text={item.text} />;
  const color = parseColor(item.text);
  if (color) return <span className="clip-swatch">
    <strong>{color.hex}</strong>{detail && <small>{color.rgb}</small>}</span>;
  const link = linkInfo(item.text);
  if (link) return <span className="clip-site">
    <Globe aria-hidden="true" strokeWidth={0.55}/>
    <strong>{link.host}</strong>
    <span>{detail ? item.text : link.path === "/" ? "" : link.title}</span>
  </span>;
  const heading = item.text.split("\n", 1)[0];
  const showTitle = heading.length <= 64;
  const body = showTitle ? item.text.slice(heading.length + 1) : item.text;
  return <span className="clip-plain">{showTitle && <strong>{heading}</strong>}
    <span>{detail ? body : body.replace(/\n{2,}/g, "\n")}</span></span>;
}

export function ClipTools({ clipboard }: { clipboard: ClipboardHistory }) {
  return <>
    <button className="shelf-action clip-record" aria-pressed={clipboard.enabled} aria-label={clipboard.enabled ? "Recording" : "Enable history"}
      data-tooltip={clipboard.enabled ? "Pause history" : "Save new copies on this PC"} onClick={clipboard.toggle}>
      {clipboard.enabled ? <Pause size={12} fill="currentColor"/> : <Play size={12} fill="currentColor"/>}
      {clipboard.enabled ? "Recording" : "Enable"}
    </button>
    <button className="shelf-action" aria-label="Images & files" aria-pressed={clipboard.rich} onClick={clipboard.toggleRich}
      data-tooltip={clipboard.rich ? "Stop saving images and file paths" : "Include images and file paths"}><Images size={14}/></button>
    <button className="shelf-action clip-delete" aria-label="Clear unpinned" data-tooltip="Clear unpinned clips"
      disabled={!clipboard.items.some(item => !item.pinned)} onClick={clipboard.clear}><Trash2 size={14}/></button>
  </>;
}

function EmptyGallery({ clipboard, filtered }: { clipboard: ClipboardHistory | null; filtered: boolean }) {
  const Icon = filtered ? Search : clipboard ? ClipboardList : NotebookPen;
  const noun = clipboard ? "clips" : "notes";
  return <div className="clip-empty">
    <span className="clip-empty-icon"><Icon size={27} strokeWidth={1.65}/></span>
    <strong>{filtered ? "No matching " + noun : clipboard ? "No clips yet." : "No saved captures yet."}</strong>
    {filtered ? <span>Try another category or search.</span> : clipboard ? <>
      <span>{clipboard.enabled ? "Copy something to see it here." : "Enable history to keep your last 40 clips."}</span>
      <small>Clips are saved unencrypted on this PC.</small>
    </> : <span>Drop text here or start a new note.</span>}
  </div>;
}

async function copyClip(item: Clip, value?: string) {
  if (item.imageKey) {
    await invoke("clipboard_copy_image", { key: item.imageKey });
  } else if (item.paths) {
    await invoke("clipboard_copy_files", { paths: item.paths });
  } else await navigator.clipboard.writeText(value ?? item.text);
}

interface GalleryProps {
  capture: QuickCaptureState;
  clipboard: ClipboardHistory | null;
  onEdit: (note: Clip) => void;
  query: string;
  savedId: string;
}

const noteFilters = ["Recent", "Pinned", "Text", "Links", "Code", "Colors"] as const;

function scrollCards(event: WheelEvent<HTMLElement>) {
  const row = event.currentTarget;
  if (row.scrollWidth <= row.clientWidth) return;
  event.stopPropagation();
  if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) row.scrollLeft += event.deltaY;
}

export function ClipGallery({ capture, clipboard, onEdit, query, savedId }: GalleryProps) {
  const [filter, setFilter] = useState<ClipFilter>("Recent");
  const [preview, setPreview] = useState("");
  const [copiedId, setCopiedId] = useState("");
  const [failed, setFailed] = useState(false);
  const [scroll, setScroll] = useState({ before: false, after: false });
  const [now, setNow] = useState(Date.now);
  const viewer = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const items = clipboard ? clipboard.items : capture.notes;
  const list = useMemo(() => filterClips(items, filter, query), [items, filter, query]);
  const active = list.find(item => item.id === preview);
  const name = clipboard ? "clipboard item" : "capture";
  const error = clipboard ? clipboard.error : /^(Could not save|This draft)/.test(capture.message) ? capture.message : "";
  const filters = clipboard ? clipFilters : noteFilters;
  const category = filter === "Recent" && !clipboard ? "All notes" : filter;
  const status = failed ? "Copy failed" : error;
  const label = clipboard ? "Clipboard items" : "Saved captures";

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 30000);
    return () => { window.clearInterval(interval); window.clearTimeout(timer.current); };
  }, []);
  useEffect(() => {
    setPreview("");
    if (strip.current) strip.current.scrollLeft = 0;
  }, [filter, query]);
  useEffect(() => {
    if (!items.length) setFilter("Recent");
  }, [items.length]);
  useEffect(() => {
    if (savedId) strip.current?.querySelector('[data-saved="true"]')?.scrollIntoView({ block:"nearest", inline:"nearest" });
  }, [savedId]);

  useEffect(() => { viewer.current?.focus(); }, [active?.id]);

  useEffect(() => {
    const row = strip.current;
    if (!row) return;
    function measure() {
      if (!row) return;
      const before = row.scrollLeft > 1;
      const after = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
      setScroll(prev => prev.before === before && prev.after === after ? prev : { before, after });
    }
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    row.addEventListener("scroll", measure);
    return () => { observer.disconnect(); row.removeEventListener("scroll", measure); };
  }, [active, filter, list.length]);

  function shift(direction: number) {
    const row = strip.current;
    if (!row) return;
    const card = row.querySelector<HTMLElement>(".clip-cell");
    const width = card ? card.offsetWidth + 8 : row.clientWidth;
    const page = Math.max(1, Math.floor((row.clientWidth + 8) / width));
    row.scrollBy({ left: direction * page * width,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }

  function back() {
    setPreview("");
    requestAnimationFrame(() => {
      const index = list.findIndex(item => item.id === preview);
      strip.current?.querySelectorAll<HTMLButtonElement>(".clip-card")[index]?.focus();
    });
  }

  async function copy(item: Clip, value?: string) {
    try {
      const copied = clipboard ? await copyClip(item, value) : await capture.copy(value ?? item.text);
      setFailed(copied === false);
      setCopiedId(copied === false ? "" : item.id);
    } catch { setFailed(true); setCopiedId(""); }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { setCopiedId(""); setFailed(false); }, 1400);
  }

  function actions(item: Clip, detail = false) {
    const color = detail && clipType(item) === "Colors" && parseColor(item.text);
    return <div className="clip-actions">
      {color && <>
        <button onClick={() => void copy(item, color.hex)}>HEX</button>
        <button onClick={() => void copy(item, color.rgb)}>RGB</button>
      </>}
      <button aria-label={(item.pinned ? "Unpin " : "Pin ") + name} aria-pressed={!!item.pinned}
        data-tooltip={item.pinned ? "Unpin" : "Pin"} onClick={() => (clipboard ?? capture).pin(item.id)}>
        <Pin size={14} fill={item.pinned ? "currentColor" : "none"}/>
      </button>
      <button aria-label={"Copy " + name} data-tooltip={copiedId === item.id ? "Copied" : "Copy"} onClick={() => void copy(item)}>
        {copiedId === item.id ? <Check size={15} color="#8ce8ac"/> : <Copy size={14}/>}
      </button>
      {!clipboard && <button aria-label="Edit capture" data-tooltip="Edit" onClick={() => onEdit(item)}><Pencil size={14}/></button>}
      <button className="clip-delete" aria-label={"Delete " + name} data-tooltip="Delete" onClick={() => {
        setPreview("");
        (clipboard ?? capture).remove(item.id);
      }}><Trash2 size={14}/></button>
    </div>;
  }

  const arrows = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 0;
    if (!step && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? list.length - 1 : index + step;
    strip.current?.querySelectorAll<HTMLButtonElement>(".clip-card")[next]?.focus();
  };

  return <section className="clip-gallery" data-volume-gesture-ignore data-source={clipboard ? "clipboard" : "notes"}
    onKeyDown={e => {
      if (active && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); back(); }
    }}>
    {active ? <>
      <div className="clip-detail-bar">
        <button onClick={back} aria-label="Back"><ArrowLeft size={14}/>{category}</button>
        {actions(active, true)}
      </div>
      <div className="clip-detail capture-body" tabIndex={0} ref={viewer} style={swatchStyle(active)}>
        <Visual item={active} detail />
      </div>
    </> : <>
      {items.length > 0 && <div className="clip-navigation">
        <nav className="clip-filters" aria-label={clipboard ? "Clipboard categories" : "Note categories"} onWheel={scrollCards}>
          {filters.map(type => <button key={type} aria-pressed={filter === type} onClick={() => setFilter(type)}>
            {type === "Recent" && !clipboard ? "All notes" : type}
          </button>)}
        </nav>
        {(scroll.before || scroll.after) && <div className="clip-actions">
          <button aria-label="Previous cards" disabled={!scroll.before} onClick={() => shift(-1)}><ChevronLeft size={16}/></button>
          <button aria-label="Next cards" disabled={!scroll.after} onClick={() => shift(1)}><ChevronRight size={16}/></button>
        </div>}
      </div>}
      <div className="clip-strip" role="list" aria-label={label} ref={strip} key={filter} onWheel={scrollCards}>
        {list.map((item, index) => {
          const type = clipType(item);
          const Icon = !clipboard && type === "Text" ? NotebookPen : icons[type];
          return <div role="listitem" key={item.id} className="clip-cell" data-kind={type} data-saved={item.id === savedId}>
            <button className="clip-card" aria-label={type + " " + item.text.slice(0, 125)}
              onClick={() => setPreview(item.id)} onKeyDown={e => arrows(e, index)} style={swatchStyle(item)}>
              <span className="clip-visual"><Visual item={item}/></span>
              <span className="clip-caption"><Icon size={13}/>{timeAgo(item.copiedAt ?? item.updatedAt, now)}
                {item.pinned && <Pin size={12} fill="currentColor"/>}</span>
            </button>
            {actions(item)}
          </div>;
        })}
        {!list.length && <EmptyGallery clipboard={clipboard} filtered={items.length > 0}/>}
      </div>
    </>}
    <span className={status ? "clip-notice" : "clip-status"} role="status">{status || (copiedId && "Copied")}</span>
  </section>;
}

function swatchStyle(item: Clip) {
  const color = !item.imageKey && !item.paths && parseColor(item.text);
  return color ? { backgroundColor: color.hex, color: color.light ? "#101014" : "white" } : undefined;
}
