import { useEffect, useRef, useState, type RefObject } from "react";
import { createPipBehavior, INITIAL_BEAT, type PipContext } from "./behavior";
import type { PipAttention } from "./attention";

export function usePipBehavior(
  hovered: boolean,
  sleeping: boolean,
  attention: RefObject<PipAttention>,
  context: PipContext = {},
) {
  const behavior = useRef<ReturnType<typeof createPipBehavior> | null>(null);
  const hover = useRef(hovered);
  const contextRef = useRef(context);
  const timerRef = useRef<number | null>(null);
  const scheduleRef = useRef<((delayMs?: number) => void) | null>(null);
  const prevHover = useRef(hovered);
  const prevDrag = useRef(Boolean(context.dragOver));
  const prevCharging = useRef(Boolean(context.charging));
  const [beat, setBeat] = useState(INITIAL_BEAT);
  const wasSleeping = useRef(false);

  useEffect(() => {
    hover.current = hovered;
    const entered = hovered && !prevHover.current;
    prevHover.current = hovered;
    if (entered && !sleeping && !wasSleeping.current) {
      scheduleRef.current?.(120);
    }
  }, [hovered, sleeping]);

  useEffect(() => {
    contextRef.current = context;
    const dragEntered = Boolean(context.dragOver) && !prevDrag.current;
    const chargePlugged = Boolean(context.charging) && !prevCharging.current;
    const chargeUnplugged = !context.charging && prevCharging.current;
    prevDrag.current = Boolean(context.dragOver);
    prevCharging.current = Boolean(context.charging);
    if ((dragEntered || chargePlugged || chargeUnplugged) && !sleeping && !wasSleeping.current) {
      scheduleRef.current?.(0);
    }
  }, [context.dragOver, context.charging, context.cpuHot, sleeping]);

  useEffect(() => {
    if (sleeping) {
      wasSleeping.current = true;
      scheduleRef.current = null;
      return;
    }
    const decide = behavior.current ??= createPipBehavior();
    const run = () => {
      const decision = decide(
        performance.now(),
        hover.current,
        attention.current,
        wasSleeping.current,
        contextRef.current,
      );
      wasSleeping.current = false;
      setBeat(decision);
      timerRef.current = window.setTimeout(run, decision.waitMs);
    };
    scheduleRef.current = (delayMs = 0) => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      if (delayMs <= 0) run();
      else timerRef.current = window.setTimeout(run, delayMs);
    };
    run();
    return () => {
      scheduleRef.current = null;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [sleeping, attention]);

  return beat;
}
