export type DockPage = "home" | "settings" | "calendar" | "focus" | "capture" | "files";
export type DockExpandedCard = "media" | "settings" | "calendar" | "bluetooth" | "privacy" | "focus" | "capture" | "files";

export interface DockItem {
  id: DockPage;
  label: string;
}

const WITH_MEDIA_ITEMS: readonly DockItem[] = [
  { id: "home", label: "Home" },
  { id: "settings", label: "Dashboard" },
  { id: "calendar", label: "Calendar" },
  { id: "focus", label: "Focus timer" },
  { id: "capture", label: "Quick capture" },
  { id: "files", label: "File Hub" },
];

const NO_MEDIA_ITEMS: readonly DockItem[] = [
  { id: "home", label: "Home" },
  { id: "calendar", label: "Calendar" },
  { id: "focus", label: "Focus timer" },
  { id: "capture", label: "Quick capture" },
  { id: "files", label: "File Hub" },
];

export function getDockItems(hasMediaSession: boolean): readonly DockItem[] {
  return hasMediaSession ? WITH_MEDIA_ITEMS : NO_MEDIA_ITEMS;
}

export function resolveDockTarget(page: DockPage, hasMediaSession: boolean): DockExpandedCard {
  if (page === "home") return hasMediaSession ? "media" : "settings";
  return page;
}

export function resolveActiveDockIndex(
  expandedType: DockExpandedCard | null,
  items: readonly DockItem[],
): number {
  if (!expandedType || expandedType === "bluetooth" || expandedType === "privacy") return -1;
  if (expandedType === "media") return items.findIndex((item) => item.id === "home");
  if (expandedType === "settings") {
    const dashboardIndex = items.findIndex((item) => item.id === "settings");
    return dashboardIndex >= 0 ? dashboardIndex : items.findIndex((item) => item.id === "home");
  }
  return items.findIndex((item) => item.id === expandedType);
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
