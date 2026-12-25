import { useEffect, useRef, type ReactNode } from "react";
import { ClipboardList, FolderClosed, Inbox, NotebookPen, Search, X } from "lucide-react";
import "../styles/shelf.css";

const viewGroups = {
  capture: [
    { id: "notes", label: "Notes", icon: NotebookPen },
    { id: "clipboard", label: "Clipboard history", icon: ClipboardList },
  ],
  files: [
    { id: "library", label: "File Hub", icon: FolderClosed },
    { id: "pocket", label: "Pocket", icon: Inbox },
  ],
} as const;
export type ShelfView = typeof viewGroups[keyof typeof viewGroups][number]["id"];

export interface ShelfNavigation {
  view: ShelfView;
  onView: (view: ShelfView) => void;
  onHome?: () => void;
}

interface ShelfToolbarProps {
  view?: ShelfView;
  onView?: (view: ShelfView) => void;
  onHome?: () => void;
  query: string;
  onSearch: (query: string) => void;
  placeholder: string;
  searchLabel: string;
  children?: ReactNode;
}

export function ShelfToolbar({ view, onView, query, onSearch, placeholder, searchLabel, children }: ShelfToolbarProps) {
  const search = useRef<HTMLInputElement>(null);
  const showViews = Boolean(view && onView);
  const isCapture = view === "notes" || view === "clipboard";
  const destinations = isCapture ? viewGroups.capture : viewGroups.files;
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== "f") return;
      if (search.current?.closest("[inert]")) return;
      event.preventDefault();
      search.current?.focus();
      search.current?.select();
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  return <div className="shelf-toolbar" data-volume-gesture-ignore>
    {showViews && (
      <nav aria-label={isCapture ? "Capture views" : "File Hub views"} className="shelf-pages">
        {destinations.map(({ id, label, icon: Icon }) => (
          <button className="shelf-action" key={id} aria-label={label} data-tooltip={label} aria-pressed={id === view}
            onClick={() => onView?.(id)}><Icon size={14}/></button>
        ))}
      </nav>
    )}
    <div className="shelf-search">
      <Search size={13} aria-hidden="true"/>
      <input ref={search} type="search" placeholder={placeholder} aria-label={searchLabel} aria-keyshortcuts="Control+f"
        value={query} onChange={e => onSearch(e.target.value)}
        onKeyDown={e => {
          if (e.key === "Escape" && query) {
            e.preventDefault();
            e.stopPropagation();
            onSearch("");
          }
        }} />
      {query && <button aria-label="Clear search" onClick={() => { onSearch(""); search.current?.focus(); }}><X size={13}/></button>}
    </div>
    <div className="shelf-actions">{children}</div>
  </div>;
}
