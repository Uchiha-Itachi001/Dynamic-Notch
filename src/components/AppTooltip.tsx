import { useEffect, useId, useRef } from "react";
import { computeTooltipPlacement, resolveTooltipBounds } from "../services/tooltipLayout";
import "../styles/app-tooltip.css";

function anchorFor(node: EventTarget | null) {
  return node instanceof Element ? node.closest<HTMLElement>("[data-tooltip]:not([data-tooltip=''])") : null;
}

export function AppTooltip() {
  const id = useId();
  const tooltipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = tooltipRef.current;
    if (!node) return;
    const tooltip = node;
    let hovered: HTMLElement | null = null;
    let focused: HTMLElement | null = null;
    let anchor: HTMLElement | null = null;
    let timer = 0;
    const listeners = new AbortController();
    const { signal } = listeners;
    const observer = new MutationObserver(position);

    function dismiss() {
      window.clearTimeout(timer);
      observer.disconnect();
      const descriptions = anchor?.getAttribute("aria-describedby")?.split(/\s+/);
      if (anchor && descriptions?.includes(id)) {
        const remaining = descriptions.filter((description) => description !== id).join(" ");
        if (remaining) anchor.setAttribute("aria-describedby", remaining);
        else anchor.removeAttribute("aria-describedby");
      }
      anchor = null;
      tooltip.hidden = true;
    }

    function position() {
      if (tooltip.hidden) return;
      const text = anchor?.dataset.tooltip;
      if (!text || !anchor?.isConnected || anchor.closest("[inert]") || !anchor.getClientRects().length) {
        dismiss();
        return;
      }

      if (tooltip.textContent !== text) tooltip.textContent = text;
      const anchorRect = anchor.getBoundingClientRect();
      const containingSurface = anchor.closest("[data-notch-surface]")?.getBoundingClientRect() ?? null;
      const mainSurface = document.querySelector(".dynamic-notch.notch-surface[data-notch-surface]")?.getBoundingClientRect() ?? null;
      const bounds = resolveTooltipBounds(containingSurface, mainSurface, {
        width: window.innerWidth,
        height: window.innerHeight,
      });

      // Reset position before measuring so a stale right-edge offset never shrinks max-content width.
      tooltip.style.left = "0px";
      tooltip.style.top = "0px";
      tooltip.style.maxWidth = `${Math.max(80, Math.min(280, bounds.right - bounds.left))}px`;
      const tipRect = tooltip.getBoundingClientRect();
      const { left, top } = computeTooltipPlacement(
        anchorRect,
        { width: tipRect.width, height: tipRect.height },
        bounds,
      );
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${top}px`;
    }

    function schedule() {
      const next = hovered ?? focused;
      if (next === anchor) return;
      dismiss();
      if (!next) return;
      anchor = next;
      timer = window.setTimeout(() => {
        tooltip.hidden = false;
        position();
        if (anchor !== next) return;
        if (next.dataset.tooltip !== next.getAttribute("aria-label")) {
          const existing = next.getAttribute("aria-describedby");
          next.setAttribute("aria-describedby", existing ? `${existing} ${id}` : id);
        }
        observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-tooltip", "hidden", "inert"] });
      }, next === hovered ? 400 : 120);
    }

    const trackPointer = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const next = anchorFor(event.type === "pointerover" ? event.target : event.relatedTarget);
      if (next === hovered) return;
      hovered = next;
      schedule();
    };

    document.addEventListener("pointerover", trackPointer, { signal, capture: true });
    document.addEventListener("pointerout", trackPointer, { signal, capture: true });
    document.addEventListener("focusin", (event) => {
      const next = event.target instanceof Element && event.target.matches(":focus-visible") ? anchorFor(event.target) : null;
      if (next === focused) return;
      focused = next;
      if (next) hovered = null;
      schedule();
    }, { signal });
    document.addEventListener("focusout", () => {
      if (!focused) return;
      focused = null;
      schedule();
    }, { signal });
    document.addEventListener("pointerdown", dismiss, { signal, capture: true });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") dismiss();
    }, { signal });
    window.addEventListener("resize", position, { signal });
    window.addEventListener("scroll", dismiss, { signal, capture: true });
    window.addEventListener("blur", () => {
      hovered = null;
      focused = null;
      dismiss();
    }, { signal });

    return () => {
      listeners.abort();
      dismiss();
    };
  }, [id]);

  return <div ref={tooltipRef} id={id} className="app-tooltip" role="tooltip" hidden />;
}
