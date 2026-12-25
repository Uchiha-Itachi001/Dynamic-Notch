export type DockPage = "media" | "settings" | "calendar" | "focus" | "clipboard" | "files";
export type DockExpandedCard = "media" | "settings" | "calendar" | "bluetooth" | "privacy" | "focus" | "capture" | "files";

export interface DockItem {
  id: DockPage;
  label: string;
}

const NO_MEDIA_ITEMS: readonly DockItem[] = [
  { id: "settings", label: "Dashboard" },
  { id: "calendar", label: "Calendar" },
  { id: "focus", label: "Focus timer" },
  { id: "clipboard", label: "Clipboard" },
  { id: "files", label: "File Hub" },
];

const WITH_MEDIA_ITEMS: readonly DockItem[] = [
  { id: "media", label: "Music" },
  ...NO_MEDIA_ITEMS,
];

export function getDockItems(hasMediaSession: boolean): readonly DockItem[] {
  return hasMediaSession ? WITH_MEDIA_ITEMS : NO_MEDIA_ITEMS;
}

export function resolveDockTarget(page: DockPage, hasMediaSession: boolean): DockExpandedCard {
  if (page === "media") return hasMediaSession ? "media" : "settings";
  if (page === "clipboard") return "capture";
  return page;
}

export function resolveActiveDockIndex(
  expandedType: DockExpandedCard | null,
  items: readonly DockItem[],
): number {
  if (!expandedType || expandedType === "bluetooth" || expandedType === "privacy") return -1;
  const dockId: DockPage = expandedType === "capture" ? "clipboard" : expandedType;
  return items.findIndex((item) => item.id === dockId);
}

export function resolveDockSlideFrom(
  current: DockExpandedCard | null,
  target: DockExpandedCard,
  items: readonly DockItem[],
): "left" | "right" | undefined {
  if (current === target) return undefined;
  const currentIndex = resolveActiveDockIndex(current, items);
  const targetIndex = resolveActiveDockIndex(target, items);
  return targetIndex > currentIndex ? "right" : "left";
}

export function shouldShowNotchDock(input: {
  expanded: boolean;
  fullscreen: boolean;
  styleIdle: boolean;
  peekActive: boolean;
}): boolean {
  return input.expanded && !input.fullscreen && input.styleIdle && !input.peekActive;
}
