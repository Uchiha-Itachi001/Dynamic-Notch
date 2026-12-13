import { notchStorage } from "../services/notchStorage.ts";
import { chooseFiles, withFilePicker } from "../services/filePicker";
import { createElement, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Archive,
  Check,
  ChevronLeft,
  ChevronRight,
  Code,
  File,
  FileImage,
  Folder,
  FolderPlus,
  FolderOpen,
  FileText,
  Film,
  LayoutGrid,
  List,
  Music,
  Pin,
  Plus,
  Presentation,
  Sheet,
  SlidersHorizontal,
  Trash2,
  Upload,
  WandSparkles,
  X,
} from "lucide-react";
import {
  clampAspectRatio,
  createTapDispatcher,
  createThumbnailQueue,
  distributeMasonryColumns,
  estimateMasonryCardHeight,
  formatFileSize,
  formatPreviewDate,
  getCachedAspectRatio,
  invalidateCachedAspectRatio,
  setCachedAspectRatio,
  stepPreviewIndex,
  thumbnailCache,
  type FilePreviewPayload,
  type TapDispatcher,
} from "../services/shortcutPreview.ts";
import { FileWorkbench, WorkbenchModes, acceptsFile, type Action } from "./FileWorkbench";
import { ShelfToolbar, type ShelfNavigation } from "./ShelfToolbar";
import "./shortcuts.css";
import "./workbench.css";

const key = "notch.fileShortcuts.v1";
const foldersKey = "notch_file_hub_folders";
const layoutKey = "notch.fileShortcutsLayout.v1";
const LIST_THUMB_SIZE = 96;
const MASONRY_THUMB_SIZE = 224;
const MASONRY_COLUMNS = 4;
const DOUBLE_TAP_MS = 350;

type ShortcutLayout = "masonry" | "list";

const thumbnailQueue = createThumbnailQueue(
  (path, size) => invoke<string | null>("shortcut_thumbnail", { path, size }),
  3,
);

const pinsKey = 'notch_file_hub_pins';
// Session-only references. Clearing Pocket never touches the original files.
const pocketStore = new Map<string, string[]>();
function readPaths(storageKey: string, temporary: boolean): string[] {
  if (temporary) return pocketStore.get(storageKey) ?? [];
  try {
    const saved: unknown = JSON.parse(notchStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(saved) ? saved.filter((p): p is string => typeof p === "string") : [];
  } catch { return []; }
}
function storePaths(storageKey: string, values: string[], temporary: boolean) {
  if (temporary) pocketStore.set(storageKey, values);
  else if (values.length) notchStorage.setItem(storageKey, JSON.stringify(values));
  else notchStorage.removeItem(storageKey);
}

function readLayout(): ShortcutLayout {
  return notchStorage.getItem(layoutKey) === "list" ? "list" : "masonry";
}
const fileName = (p: string) => p.split(/[\\/]/).pop() || p;
const dirName = (p: string) => p.slice(0, p.length - fileName(p).length);
const fileExt = (p: string) => fileName(p).match(/\.([^.]+)$/)?.[1].toLowerCase() ?? "";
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
function format(path: string, folder = false) {
  if (folder) return { name: "Folders", icon: Folder };
  const extension = fileExt(path);
  return formats.find(f => f.extensions.test(extension)) ?? { name: "Other", icon: File };
}

type PreviewState = {
  path: string;
  loading: boolean;
  data: FilePreviewPayload | null;
  fallbackSrc: string | null;
  error: string | null;
};

type ObserveThumb = (node: Element, onVisible: (visible: boolean) => void) => () => void;

function useShortcutThumb(path: string, size: number, observeThumb: ObserveThumb) {
  const element = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState<string | null>(() => thumbnailCache.get(path)?.src ?? null);

  useEffect(() => {
    const cached = thumbnailCache.get(path);
    if (cached !== undefined && (cached.src === null || cached.size >= size)) {
      setImage(cached.src);
      return;
    }
    setImage(cached?.src ?? null);
    const node = element.current;
    if (!node) return;
    let active = true;
    let started = false;
    let cancelled = false;

    const unobserve = observeThumb(node, (visible) => {
      if (!visible) {
        if (started && thumbnailQueue.cancel(path, size)) {
          cancelled = true;
          started = false;
        }
        return;
      }
      const hit = thumbnailCache.get(path);
      if (hit !== undefined && (hit.src === null || hit.size >= size)) {
        if (active) setImage(hit.src);
        return;
      }
      if (started) return;
      started = true;
      cancelled = false;
      thumbnailQueue.load(path, size).then((src) => {
        if (cancelled) return;
        thumbnailCache.set(path, src, size);
        if (active) setImage(src);
      });
    });

    return () => {
      active = false;
      if (started && thumbnailQueue.cancel(path, size)) cancelled = true;
      unobserve();
    };
  }, [path, size, observeThumb]);

  return { element, image };
}

function FileThumbnail({
  path,
  observeThumb,
  onPreview,
}: {
  path: string;
  observeThumb: ObserveThumb;
  onPreview: (path: string) => void;
}) {
  const { element, image } = useShortcutThumb(path, LIST_THUMB_SIZE, observeThumb);
  const fmt = format(path);
  return (
    <div ref={element} className="file-thumb">
      <button
        type="button"
        data-tooltip="Preview file"
        aria-label={"Preview " + fileName(path)}
        onClick={() => onPreview(path)}
      >
        {image ? (
          <img draggable={false} alt="" decoding="async" src={image} />
        ) : (
          <i data-kind={fmt.name}>{createElement(fmt.icon)}</i>
        )}
      </button>
    </div>
  );
}

function PinButton({ path, pinned, toggle }: { path: string; pinned: boolean; toggle: (path: string) => void }) {
  const action = pinned ? "Unpin" : "Pin";
  return <button type="button" className="shortcut-pin" data-tooltip={action} aria-label={action + " " + fileName(path)}
    aria-pressed={pinned} onClick={() => toggle(path)}><Pin size={13} /></button>;
}

function MasonryCard({
  path,
  observeThumb,
  onTap,
  pinned, toggle, onRemove, folder, onDrag,
}: {
  path: string;
  observeThumb: ObserveThumb;
  onTap: (path: string, detail: number) => void;
  pinned: boolean;
  toggle: (path: string) => void;
  onRemove: (path: string) => void;
  folder: boolean;
  onDrag: (path: string) => void;
}) {
  const { element, image } = useShortcutThumb(path, MASONRY_THUMB_SIZE, observeThumb);
  const [aspect, setAspect] = useState<number | undefined>(() => getCachedAspectRatio(path));
  const fmt = format(path, folder);
  const ext = folder ? "" : fileExt(path);

  function handleCardTap(event: MouseEvent<HTMLButtonElement>) {
    onTap(path, event.detail);
  }

  return (
    <article ref={element} className="masonry-card" data-kind={fmt.name}
      draggable onDragStart={event => { event.preventDefault(); onDrag(path); }}>
      <button
        type="button"
        className="masonry-card-media"
        data-tooltip={folder ? fileName(path) + " · Drag to copy" : fileName(path) + " · Double-click to open or drag to copy"}
        aria-label={(folder ? "Open folder " : "Preview ") + fileName(path)}
        onClick={handleCardTap}
      >
        {image ? (
          <img draggable={false}
            alt=""
            decoding="async"
            src={image}
            style={aspect ? { aspectRatio: String(aspect) } : undefined}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (!img.naturalWidth || !img.naturalHeight) return;
              setCachedAspectRatio(path, img.naturalWidth, img.naturalHeight);
              setAspect(clampAspectRatio(img.naturalWidth, img.naturalHeight));
            }}
          />
        ) : (
          <span className="masonry-card-placeholder" data-kind={fmt.name} aria-hidden="true">
            {folder ? <span className="shortcut-folder" /> : <span className="shortcut-document">
              {createElement(fmt.icon, { size: 20 })}
              <span>{ext.slice(0, 6).toUpperCase() || "FILE"}</span>
            </span>}
          </span>
        )}
      </button>
      <div className="masonry-card-bar">
        <button
          type="button"
          className="masonry-card-open"
          data-tooltip={path}
          onClick={handleCardTap}
        >
          <span>{fileName(path)}</span>
        </button>
        <PinButton path={path} pinned={pinned} toggle={toggle} />
        <button
          type="button"
          className="masonry-card-remove"
          data-tooltip="Remove shortcut"
          aria-label={"Remove shortcut for " + fileName(path)}
          onClick={(e) => {
            e.stopPropagation();
            onRemove(path);
          }}
        >
          <X size={11} />
        </button>
      </div>
    </article>
  );
}

function postFiles(files: File[]) {
  const host = (window as Window & { chrome?: { webview?: { postMessageWithAdditionalObjects(message: string, files: File[]): void } } }).chrome?.webview;
  if (!host) throw new Error("Windows file access is unavailable.");
  host.postMessageWithAdditionalObjects("shortcut-drop", files);
}

function dropTarget(target: EventTarget): Action | "shelf" {
  const tile = target instanceof Element && target.closest<HTMLElement>("[data-hub-tool]");
  return tile ? tile.dataset.hubTool as Action : "shelf";
}

interface ShelfProps extends ShelfNavigation {
  initialFiles: File[] | null;
  view: "library" | "pocket";
}

export default function Shortcuts(props: ShelfProps) {
  const sent = useRef<File[] | null>(null);
  return <Shelf key={props.view} {...props} sent={sent} />;
}

function Shelf({ initialFiles, sent, view, onView, onHome }: ShelfProps & {
  sent: { current: File[] | null };
}) {
  const temporary = view === "pocket";
  const [tool, setTool] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const previewReqId = useRef(0);
  const [selected, setFilter] = useState("All");
  const [layout, setLayout] = useState<ShortcutLayout>(readLayout);
  const [newestFirst, setNewestFirst] = useState(true);
  const picker = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const tapDispatcherRef = useRef<TapDispatcher | null>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const observerCallbacks = useRef(new Map<Element, (visible: boolean) => void>());
  const [paths, setPaths] = useState(() => readPaths(key, temporary));
  const [query, setQuery] = useState("");
  const [folders, setFolders] = useState(() => new Set(readPaths(foldersKey, temporary)));
  const [pins, setPins] = useState(() => readPaths(pinsKey, temporary));
  function savePins(next: string[]) {
    storePaths(pinsKey, next, temporary);
    setPins(next);
  }
  function togglePin(path: string) {
    savePins(pins.includes(path) ? pins.filter(p => p !== path) : [...pins, path]);
  }
  const present = useMemo(() => new Set(paths.map(p => format(p, folders.has(p)).name)), [paths, folders]);
  const filters = ["All", ...(pins.length ? ["Pinned"] : []), ...["Folders", ...formats.map(f => f.name), "Other"].filter(f => present.has(f))];
  const filter = filters.includes(selected) ? selected : "All";
  const visiblePaths = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const matches = paths.filter(path => path.toLocaleLowerCase().includes(needle) &&
      (filter === "All" || (filter === "Pinned" && pins.includes(path)) || format(path, folders.has(path)).name === filter));
    if (newestFirst) matches.reverse();
    return matches.sort((a, b) => Number(pins.includes(b)) - Number(pins.includes(a)));
  }, [paths, pins, filter, newestFirst, folders, query]);
  const previewPaths = useMemo(() => visiblePaths.filter(path => !folders.has(path)), [visiblePaths, folders]);
  const current = useRef(paths);
  const [repair, setRepair] = useState("");
  const target = useRef("");
  const [ready, setReady] = useState(false);
  const [hover, setHover] = useState<Action | "shelf" | null>(null);
  const [message, setMessage] = useState("");
  function locate(path: string) { target.current = path; setRepair(path); setMessage(""); }
  function save(next: string[], addedFolder?: string) {
    const dirs = new Set(readPaths(foldersKey, temporary).filter(path => next.includes(path)));
    if (addedFolder) dirs.add(addedFolder);
    storePaths(foldersKey, [...dirs], temporary);
    setFolders(dirs);
    storePaths(key, next, temporary);
    current.current = next;
    setPaths(next);
  }
  function dragOut(path: string) {
    tapDispatcherRef.current?.cancel();
    void invoke("shortcut_drag", { path }).catch(error => setMessage(String(error)));
  }

  async function pickFolder() {
    try {
      const path = await withFilePicker(() => invoke<string | null>("shortcut_pick_folder"));
      if (!path) return;
      const existing = current.current.find(p => p.toLowerCase() === path.toLowerCase());
      save(existing ? current.current : [...current.current, path], existing ?? path);
      setSource(existing ?? path);
      setQuery("");
      setFilter("Folders");
      setMessage("");
    } catch (error) { setMessage(String(error)); }
  }

  function changeLayout(next: ShortcutLayout) {
    tapDispatcherRef.current?.cancel();
    setLayout(next);
    notchStorage.setItem(layoutKey, next);
  }

  useEffect(() => {
    const rootEl = scrollRef.current;
    if (!rootEl) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          observerCallbacks.current.get(entry.target)?.(entry.isIntersecting);
        }
      },
      { root: rootEl, rootMargin: "80px 0px" },
    );
    observerRef.current = observer;
    observerCallbacks.current.forEach((_, node) => observer.observe(node));
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, []);

  const observeThumb = useCallback<ObserveThumb>((node, onVisible) => {
    observerCallbacks.current.set(node, onVisible);
    observerRef.current?.observe(node);
    return () => {
      observerCallbacks.current.delete(node);
      observerRef.current?.unobserve(node);
    };
  }, []);

  const closePreview = useCallback(() => {
    previewReqId.current += 1;
    setPreview(null);
  }, []);

  const openPreview = useCallback((path: string) => {
    const reqId = previewReqId.current + 1;
    previewReqId.current = reqId;
    const fallbackSrc = thumbnailCache.get(path)?.src ?? null;
    setPreview({ path, loading: true, data: null, fallbackSrc, error: null });
    invoke<FilePreviewPayload>("shortcut_preview", { path })
      .then((data) => {
        if (previewReqId.current !== reqId) return;
        setPreview({ path, loading: false, data, fallbackSrc, error: null });
      })
      .catch((error) => {
        if (previewReqId.current !== reqId) return;
        thumbnailCache.invalidate(path);
        invalidateCachedAspectRatio(path);
        setPreview({ path, loading: false, data: null, fallbackSrc: null, error: String(error) });
      });
  }, []);

  useEffect(() => {
    if (preview && !paths.includes(preview.path)) closePreview();
  }, [paths, preview, closePreview]);

  useEffect(() => {
    if (!preview) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closePreview();
        return;
      }
      if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && previewPaths.length > 1) {
        e.preventDefault();
        e.stopPropagation();
        const idx = previewPaths.indexOf(preview.path);
        const nextIdx = stepPreviewIndex(idx, e.key === "ArrowLeft" ? -1 : 1, previewPaths.length);
        if (nextIdx >= 0) openPreview(previewPaths[nextIdx]);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [preview, previewPaths, closePreview, openPreview]);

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
          const folder = await invoke<boolean>("shortcut_file", { path, open: false });
          if (!active || (old && old !== target.current)) return;
          if (old) {
            thumbnailCache.invalidate(old);
            invalidateCachedAspectRatio(old);
          }
          thumbnailCache.invalidate(path);
          invalidateCachedAspectRatio(path);
          const next = current.current.filter(p => p !== old);
          if (!next.some(p => p.toLowerCase() === path.toLowerCase())) next.push(path);
          if (old) savePins([...new Set(readPaths(pinsKey, temporary).map(p => p === old ? next.find(n => n.toLowerCase() === path.toLowerCase())! : p))]);
          const actual = next.find(p => p.toLowerCase() === path.toLowerCase())!;
          save(next, folder ? actual : undefined);
          setSource(actual);
          if (old) locate("");
        } catch (error) { errors.push(String(error)); }
      }
      if (active) {
        setMessage(errors[0] ?? "");
        if (!errors.length && payload.length) {
          setFilter("All");
          setQuery("");
        }
      }
    });
    Promise.all([token, listener]).then(() => { if (active) setReady(true); }).catch(error => { if (active) { setMessage(String(error)); } });
    return () => { active = false; void token.then(token => invoke("stop_shortcut_drop", { token })).catch(() => {}); void listener.then(stop => stop()).catch(() => {}); };
  }, []);

  useEffect(() => {
    if (!ready || !initialFiles?.length || sent.current === initialFiles) return;
    sent.current = initialFiles;
    try { postFiles(initialFiles); } catch (e) { setMessage(String(e)); }
  }, [ready, initialFiles]);

  const open = useCallback(async (path: string) => {
    try { await invoke("shortcut_file", { path, open: true }); setMessage(""); }
    catch (error) {
      const errorText = String(error);
      if (!errorText.includes("default app")) {
        thumbnailCache.invalidate(path);
        invalidateCachedAspectRatio(path);
        locate(path);
      }
      setMessage(errorText);
    }
  }, []);

  useEffect(() => {
    const dispatcher = createTapDispatcher(
      openPreview,
      (path) => { void open(path); },
      DOUBLE_TAP_MS,
    );
    tapDispatcherRef.current = dispatcher;
    return () => {
      dispatcher.cancel();
      if (tapDispatcherRef.current === dispatcher) tapDispatcherRef.current = null;
    };
  }, [openPreview, open]);

  const handleCardTap = useCallback((path: string, detail: number) => {
    tapDispatcherRef.current?.tap(path, detail);
  }, []);

  function removeShortcut(path: string) {
    try {
      tapDispatcherRef.current?.cancel(path);
      thumbnailCache.invalidate(path);
      invalidateCachedAspectRatio(path);
      if (pins.includes(path)) savePins(pins.filter(p => p !== path));
      save(current.current.filter(p => p !== path));
      if (target.current === path) locate("");
    } catch (error) { setMessage(String(error)); }
  }

  function stepPreview(delta: -1 | 1) {
    if (!preview || previewPaths.length < 2) return;
    const nextIdx = stepPreviewIndex(previewPaths.indexOf(preview.path), delta, previewPaths.length);
    if (nextIdx >= 0) openPreview(previewPaths[nextIdx]);
  }

  const masonryColumns = layout === "masonry"
    ? distributeMasonryColumns(visiblePaths, MASONRY_COLUMNS, (path) =>
      estimateMasonryCardHeight(format(path).name, getCachedAspectRatio(path)))
    : [];

  const toolPath = paths.includes(source) ? source : "";
  function closeTools() {
    setTool(null);
    setMessage("");
  }
  function showTool(next: Action, requested?: string) {
    tapDispatcherRef.current?.cancel();
    setFilterOpen(false);
    setMessage("");
    closePreview();
    const compatible = (path: string) => acceptsFile(next, path, folders.has(path));
    setSource(requested ?? ((tool && toolPath && compatible(toolPath)) ? toolPath : visiblePaths.find(compatible) ?? ""));
    setTool(next);
  }
  function search(value: string) {
    closePreview();
    closeTools();
    setFilterOpen(false);
    setQuery(value);
  }
  function clearFilters() {
    setFilter("All");
    setQuery("");
  }
  const previewFmt = preview ? format(preview.path) : null;
  const previewImageSrc = preview ? (preview.data?.src ?? (preview.loading ? preview.fallbackSrc : null)) : null;
  const previewMetaParts = preview?.data
    ? [
        preview.data.extension ? preview.data.extension.toUpperCase() : previewFmt?.name ?? "File",
        formatFileSize(preview.data.sizeBytes),
        formatPreviewDate(preview.data.modifiedMs),
      ].filter(Boolean)
    : [];

  const layoutAction = layout === "list" ? "Masonry preview" : "Two-column list";
  const selectFiles = () => chooseFiles(picker.current);
  const addLabel = repair ? "Locate file" : tool ? "Choose file" : "Add shortcut";

  return <section className="shortcut-page" data-volume-gesture-ignore
    onClick={e => e.stopPropagation()}
    onPointerDown={e => {
      if (filterOpen && !(e.target as Element).closest(".shortcut-filter")) setFilterOpen(false);
    }}
    onKeyDown={e => {
      if (e.key !== "Escape") return;
      if (filterOpen) { setFilterOpen(false); filterTrigger.current?.focus(); }
      else if (tool && !busy) closeTools();
      else return;
      e.stopPropagation();
      e.preventDefault();
    }}
    onDragOver={e => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = busy ? "none" : "copy";
      setHover(busy ? null : repair ? "shelf" : dropTarget(e.target));
    }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHover(null); }}
    onDrop={e => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault(); e.stopPropagation(); setHover(null);
      if (busy) return;
      setFilterOpen(false);
      closePreview();
      const destination = dropTarget(e.target);
      if (!repair && destination !== "shelf") showTool(destination, "");
      try { postFiles(Array.from(e.dataTransfer.files)); } catch (error) { setMessage(String(error)); }
    }}>
    <ShelfToolbar view={view} onView={next => {
      if (next === view) { closeTools(); closePreview(); }
      else onView(next);
    }} onHome={onHome} query={query} onSearch={search}
      placeholder={temporary ? "Search Pocket" : "Search files"} searchLabel="Search files and folders">
      {!tool && !preview && <>
        {temporary && paths.length > 0 && <button className="shelf-action" aria-label="Clear Pocket"
          data-tooltip="Clear Pocket and keep originals" onClick={() => { save([]); savePins([]); locate(""); clearFilters(); }}>
          <Trash2 size={15} />
        </button>}
        <div className="shortcut-filter" onBlur={e => {
          if (!e.currentTarget.contains(e.relatedTarget)) setFilterOpen(false);
        }}>
          <button ref={filterTrigger} className="shelf-action" aria-label="Filter and sort files" aria-expanded={filterOpen}
            data-active={filter !== "All" || !newestFirst} data-tooltip={filter === "All" ? "Filter and sort" : "Showing " + filter}
            onClick={() => setFilterOpen(value => !value)}>
            <SlidersHorizontal size={14} />
          </button>
          {filterOpen && <div className="shortcut-filters">
            <button aria-label="Newest shortcuts first" aria-pressed={newestFirst}
              onClick={() => setNewestFirst(value => !value)}>
              {newestFirst ? <ArrowDownWideNarrow size={14}/> : <ArrowUpNarrowWide size={14}/>}
              {newestFirst ? "Newest first" : "Oldest first"}
            </button>
            <nav aria-label="File types">
              {filters.map(f => <button key={f} aria-pressed={filter === f} onClick={() => {
                setFilter(f);
                setFilterOpen(false);
                filterTrigger.current?.focus();
              }}>{f}{f === filter && <Check size={14} />}</button>)}
            </nav>
          </div>}
        </div>
        <button className="shelf-action" aria-label={layoutAction} data-tooltip={layoutAction}
          onClick={() => changeLayout(layout === "list" ? "masonry" : "list")}>
          {layout === "list" ? <LayoutGrid size={15} /> : <List size={15} />}
        </button>
      </>}
      {!preview && !repair && (!tool || tool === "zip") && <button className="shelf-action" aria-label="Add folder"
        disabled={busy} data-tooltip="Add folder" onClick={pickFolder}><FolderPlus size={15} /></button>}
      {!preview && <button className="shelf-action" aria-label={addLabel} data-tooltip={addLabel}
        disabled={!ready || busy} onClick={selectFiles}><Plus size={17} /></button>}
      {preview && <button className="shelf-action" aria-label="Back" data-tooltip="Close preview" autoFocus onClick={closePreview}>
        <X size={15} />
      </button>}
    </ShelfToolbar>
    <div className="shortcut-body" data-hover={hover === "shelf"}>
      <WorkbenchModes action={tool} path={tool ? toolPath : preview?.path ?? visiblePaths[0] ?? ""}
        busy={busy} hover={hover} onSelect={action => action === tool ? closeTools() : showTool(action, preview?.path)} />
      {tool && <FileWorkbench key={tool + ":" + toolPath} action={tool} path={toolPath} paths={paths}
        folder={folders.has(toolPath)} busy={busy} setBusy={setBusy} close={closeTools}
        select={setSource} dragOut={dragOut} pick={selectFiles}
        onSaved={(path, folder) => {
          const next = readPaths(key, temporary);
          if (!next.includes(path)) save([...next, path], folder ? path : undefined);
          clearFilters();
        }} />}
      <div ref={scrollRef} className="shortcut-scroll" hidden={!!tool || !!preview}>
      {visiblePaths.length > 0 && layout === "masonry" && (
        <div className="shortcut-masonry">
          {masonryColumns.map((col, colIdx) => (
            <div key={colIdx} className="masonry-col">
              {col.map(path => (
                <MasonryCard
                  key={path}
                  path={path}
                  observeThumb={observeThumb}
                  folder={folders.has(path)}
                  onDrag={dragOut}
                  onTap={folders.has(path) ? open : handleCardTap}
                  pinned={pins.includes(path)} toggle={togglePin}
                  onRemove={removeShortcut}
                />
              ))}
            </div>
          ))}
        </div>
      )}
      {visiblePaths.length > 0 && layout === "list" && (
        <ul className="shortcut-list">
          {visiblePaths.map(path => (
            <li key={path} draggable onDragStart={event => { event.preventDefault(); dragOut(path); }}>
              {folders.has(path) ? <div className="file-thumb"><button aria-label={"Open folder " + fileName(path)}
                onClick={() => void open(path)}><i data-kind="Folders"><Folder size={16} /></i></button></div>
                : <FileThumbnail path={path} observeThumb={observeThumb} onPreview={openPreview} />}
              <button className="shortcut-open" onClick={() => void open(path)} data-tooltip={path}>
                <span><b>{fileName(path)}</b><small>{dirName(path)}</small></span>
              </button>
              <PinButton path={path} pinned={pins.includes(path)} toggle={togglePin} />
              <button data-tooltip="Remove shortcut" aria-label={"Remove shortcut for " + fileName(path)}
                onClick={() => removeShortcut(path)}><X size={15} /></button>
            </li>
          ))}
        </ul>
      )}
      {visiblePaths.length === 0 && <div className="hub-empty">
        {paths.length ? <>
          <strong>No matching files</strong>
          <button onClick={clearFilters}>Show all files</button>
        </> : <>
          <button className="hub-drop" onClick={selectFiles} disabled={!ready}>
            <span className="hub-drop-icon" aria-hidden="true"><FolderOpen size={39} /><Upload size={16} /></span>
            {temporary ? "Drop files into Pocket" : "Drop files or folders here"}
          </button>
          <span>{temporary ? "Shortcuts clear when Notch closes" : "Or click to choose files"}</span>
        </>}
      </div>}
    </div>
    {preview && previewFmt && <div className="file-preview" role="region" aria-label="File preview">
      <div className="file-preview-stage" onDoubleClick={() => { void open(preview.path); closePreview(); }}>
        {previewImageSrc ? (
          <img src={previewImageSrc} decoding="async" alt={fileName(preview.path)} />
        ) : preview.data?.kind === "text" ? (
          <div className="file-preview-text" onPointerDown={e => e.stopPropagation()}>
            <pre>{preview.data.text || "(Empty file)"}</pre>
            {preview.data.truncated && <small>Preview truncated</small>}
          </div>
        ) : (
          <div className="file-preview-empty">
            <i data-kind={previewFmt.name}>{createElement(previewFmt.icon)}</i>
            <small>{preview.error ?? (preview.loading ? "Loading preview..." : "No visual preview")}</small>
          </div>
        )}
      </div>
      <div className="file-preview-meta">
        <b data-tooltip={preview.path}>{fileName(preview.path)}</b>
        {previewMetaParts.length > 0 && <small className="file-preview-stats">{previewMetaParts.join(" · ")}</small>}
        <small className="file-preview-dir" data-tooltip={dirName(preview.path)}>{dirName(preview.path)}</small>
        <div className="file-preview-actions">
          {preview.error ? (
            <button type="button" className="file-preview-primary" onClick={() => { locate(preview.path); closePreview(); }}>Locate file</button>
          ) : (
            <button type="button" className="file-preview-primary" onClick={() => { void open(preview.path); closePreview(); }}>Open file</button>
          )}
          {!preview.error && <button aria-label="File tools" data-tooltip="File tools" onClick={() =>
            showTool(acceptsFile("convert", preview.path, false) ? "convert" : "zip", preview.path)
          }><WandSparkles size={14} /></button>}
          {previewPaths.length > 1 && <>
            <button type="button" aria-label="Previous file" data-tooltip="Previous file" onClick={() => stepPreview(-1)}><ChevronLeft size={14} /></button>
            <button type="button" aria-label="Next file" data-tooltip="Next file" onClick={() => stepPreview(1)}><ChevronRight size={14} /></button>
          </>}
        </div>
      </div>
    </div>}
      {(repair || message) && <div className="shortcut-notice" role="status">
        <span>{repair ? "Drop a replacement for " + fileName(repair) : message}</span>
        {repair && <button onClick={selectFiles}>Browse</button>}
        <button aria-label={repair ? "Cancel" : "Dismiss"} onClick={() => locate("")}><X size={14}/></button>
      </div>}
    </div>
    <input hidden multiple={!repair} ref={picker} type="file" onChange={e => {
      const files = Array.from(e.target.files ?? []); e.target.value = "";
      try { if (files.length) postFiles(files); } catch (error) { setMessage(String(error)); }
    }}/>
  </section>;
}
