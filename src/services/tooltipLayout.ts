export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface TooltipBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  insideSurface: boolean;
}

const SURFACE_MIN_WIDTH = 160;
const SURFACE_MIN_HEIGHT = 90;
const SURFACE_PADDING = 10;
const VIEWPORT_MARGIN = 8;

function isExpandedSurface(rect: RectLike | null | undefined): rect is RectLike {
  return Boolean(rect && rect.width >= SURFACE_MIN_WIDTH && rect.height >= SURFACE_MIN_HEIGHT);
}

export function resolveTooltipBounds(
  containingSurface: RectLike | null | undefined,
  mainSurface: RectLike | null | undefined,
  viewport: { width: number; height: number },
): TooltipBounds {
  const target = isExpandedSurface(containingSurface)
    ? containingSurface
    : isExpandedSurface(mainSurface)
      ? mainSurface
      : null;

  if (target) {
    return {
      left: target.left + SURFACE_PADDING,
      top: target.top + SURFACE_PADDING,
      right: target.right - SURFACE_PADDING,
      bottom: target.bottom - SURFACE_PADDING,
      insideSurface: true,
    };
  }

  return {
    left: VIEWPORT_MARGIN,
    top: VIEWPORT_MARGIN,
    right: viewport.width - VIEWPORT_MARGIN,
    bottom: viewport.height - VIEWPORT_MARGIN,
    insideSurface: false,
  };
}

export function computeTooltipPlacement(
  anchor: { left: number; top: number; bottom: number; width: number },
  tooltipSize: { width: number; height: number },
  bounds: TooltipBounds,
  gap = 8,
): { left: number; top: number } {
  const maxLeft = Math.max(bounds.left, bounds.right - tooltipSize.width);
  const centeredLeft = anchor.left + (anchor.width - tooltipSize.width) / 2;
  const left = Math.round(Math.max(bounds.left, Math.min(centeredLeft, maxLeft)));

  const above = anchor.top - tooltipSize.height - gap;
  const maxTop = Math.max(bounds.top, bounds.bottom - tooltipSize.height);
  const preferredTop = above >= bounds.top ? above : anchor.bottom + gap;
  const top = Math.round(Math.max(bounds.top, Math.min(preferredTop, maxTop)));

  return { left, top };
}
