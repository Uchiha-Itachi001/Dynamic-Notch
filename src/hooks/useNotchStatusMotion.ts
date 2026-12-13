import { useLayoutEffect, useRef, type RefObject } from "react";

const parts = ["time", "period", "battery"] as const;
type Part = typeof parts[number];

type Bounds = { x: number; y: number; width: number; height: number };
type StatusMotion = { copies: Map<Part, HTMLElement>; finish: () => void };

function isIdlePanel(key: string) {
  return key === "compact" || key === "split-idle";
}

export function isNotchStatusTransition(from: string, to: string) {
  return (to === "settings" && isIdlePanel(from)) || (from === "settings" && isIdlePanel(to));
}

// Ignore the panel's reveal offset. The copy is anchored to the same center
// line independently, directly inside the resizing notch silhouette.
function statusBounds(element: HTMLElement, panel: HTMLElement, zoom: number): Bounds {
  const rect = element.getBoundingClientRect();
  const parent = panel.getBoundingClientRect();
  return { x: (rect.left - parent.left - parent.width / 2) / zoom, y: (rect.top - parent.top) / zoom + panel.offsetTop,
    width: rect.width / zoom, height: rect.height / zoom };
}

export function useNotchStatusMotion(
  stateKey: string,
  currentRef: RefObject<HTMLDivElement | null>,
  outgoingRef: RefObject<HTMLDivElement | null>,
  layerRef: RefObject<HTMLDivElement | null>,
) {
  const previousKey = useRef(stateKey);
  const running = useRef<StatusMotion | null>(null);

  useLayoutEffect(() => {
    const previous = previousKey.current;
    if (previous === stateKey) return;
    previousKey.current = stateKey;
    const current = currentRef.current;
    const outgoing = outgoingRef.current;
    const layer = layerRef.current;
    if (!isNotchStatusTransition(previous, stateKey) || !current || !outgoing || !layer
      || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      running.current?.finish();
      return;
    }

    // Continue from the on-screen position when the notch reverses mid-flight.
    const visibleBounds = new Map<Part, Bounds>();
    const anchor = layer.getBoundingClientRect();
    const wrapper = layer.closest(".notch-continuous");
    const zoom = wrapper ? new DOMMatrixReadOnly(getComputedStyle(wrapper).transform).a : 1;
    for (const [part, copy] of running.current?.copies ?? []) {
      const rect = copy.getBoundingClientRect();
      visibleBounds.set(part, { x: (rect.left - anchor.left) / zoom, y: (rect.top - anchor.top) / zoom,
        width: rect.width / zoom, height: rect.height / zoom });
    }
    running.current?.finish();

    const timing = getComputedStyle(layer);
    const resize = layer.closest(".notch-surface")?.getAnimations().find((animation) =>
      "transitionProperty" in animation && animation.transitionProperty === "height");
    // CSS shortens a transition when its direction reverses before completion.
    const duration = resize?.effect?.getComputedTiming().activeDuration
      ?? Number(timing.getPropertyValue("--notch-status-motion-ms"));
    const easing = timing.getPropertyValue("--surface-spring").trim();
    const copies = new Map<Part, HTMLElement>();
    const motions: { animation: Animation; source: HTMLElement; destination: HTMLElement }[] = [];
    for (const part of parts) {
      const selector = `[data-notch-status="${part}"]`;
      const source = outgoing.querySelector<HTMLElement>(selector);
      const destination = current.querySelector<HTMLElement>(selector);
      if (!source || !destination) continue;
      const start = visibleBounds.get(part) ?? statusBounds(source, outgoing, zoom);
      const end = statusBounds(destination, current, zoom);
      if (!start.width || !start.height || !end.width || !end.height) continue;

      const copy = destination.cloneNode(true) as HTMLElement;
      const computed = getComputedStyle(destination);
      for (const property of ["font-family", "font-size", "font-weight", "line-height", "letter-spacing", "font-variant-numeric", "color"]) {
        copy.style.setProperty(property, computed.getPropertyValue(property));
      }
      Object.assign(copy.style, { position: "absolute", top: "0", left: "0", transformOrigin: "0 0",
        width: `${end.width}px`, height: `${end.height}px`, whiteSpace: "nowrap" });
      layer.append(copy);
      const animation = copy.animate([
        { transform: `translate(${start.x}px, ${start.y}px) scale(${start.width / end.width}, ${start.height / end.height})` },
        { transform: `translate(${end.x}px, ${end.y}px) scale(1)` },
      ], { duration, easing, fill: "both" });
      source.style.opacity = "0";
      destination.style.opacity = "0";
      copies.set(part, copy);
      motions.push({ animation, source, destination });
    }
    if (!motions.length) return;

    const motion: StatusMotion = { copies, finish: () => {
      if (running.current !== motion) return;
      running.current = null;
      for (const { animation, source, destination } of motions) {
        animation.cancel();
        source.style.removeProperty("opacity");
        destination.style.removeProperty("opacity");
      }
      for (const copy of copies.values()) copy.remove();
    } };
    running.current = motion;
    void Promise.allSettled(motions.map(({ animation }) => animation.finished)).then(motion.finish);
  }, [stateKey, currentRef, outgoingRef, layerRef]);

  useLayoutEffect(() => () => running.current?.finish(), []);
}
