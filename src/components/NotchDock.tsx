import type { CSSProperties, MouseEvent } from "react";
import { CalendarDays, ClipboardList, FolderClosed, LayoutDashboard, Music, NotebookPen, Timer, X } from "lucide-react";
import type { DockItem, DockPage } from "../services/notchDockModel";
import "../styles/notch-dock.css";

const DOCK_ICONS: Record<DockPage, typeof Music> = {
  media: Music,
  settings: LayoutDashboard,
  calendar: CalendarDays,
  focus: Timer,
  capture: NotebookPen,
  clipboard: ClipboardList,
  files: FolderClosed,
};

export function NotchDock({
  items,
  activeIndex,
  onSelect,
  onClose,
  onMouseEnter,
}: {
  items: readonly DockItem[];
  activeIndex: number;
  onSelect: (page: DockPage) => void;
  onClose: (event?: MouseEvent<HTMLButtonElement>) => void;
  onMouseEnter?: () => void;
}) {
  const pillStyle = {
    "--dock-count": items.length,
    "--dock-active-index": Math.max(0, activeIndex),
  } as CSSProperties;

  return (
    <div
      className="notch-bottom-dock"
      data-volume-gesture-ignore
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <nav
        data-notch-surface
        className="notch-dock-pill"
        aria-label="Notch screens"
        style={pillStyle}
        onMouseEnter={onMouseEnter}
      >
        <div className="notch-dock-track">
          {activeIndex >= 0 && <span className="notch-dock-indicator" aria-hidden="true" />}
          {items.map((item, index) => {
            const Icon = DOCK_ICONS[item.id];
            const active = index === activeIndex;
            return (
              <button
                key={item.id}
                type="button"
                className="notch-dock-button"
                aria-label={item.label}
                aria-current={active ? "page" : undefined}
                data-tooltip={item.label}
                onClick={() => onSelect(item.id)}
              >
                <Icon size={14} strokeWidth={active ? 2.2 : 1.95} aria-hidden="true" />
              </button>
            );
          })}
        </div>
      </nav>
      <button
        type="button"
        data-notch-surface
        className="notch-dock-close"
        aria-label="Close notch"
        data-tooltip="Close"
        onMouseEnter={onMouseEnter}
        onClick={onClose}
      >
        <X size={14} strokeWidth={2.3} aria-hidden="true" />
      </button>
    </div>
  );
}
