import { useEffect, useRef, useState, type RefObject } from "react";
import { createPipBehavior, INITIAL_BEAT } from "./behavior";
import type { PipAttention } from "./attention";

export function usePipBehavior(hovered: boolean, sleeping: boolean, attention: RefObject<PipAttention>) {
  const behavior = useRef<ReturnType<typeof createPipBehavior> | null>(null);
  const hover = useRef(hovered);
  const [beat, setBeat] = useState(INITIAL_BEAT);
  const wasSleeping = useRef(false);

  useEffect(() => { hover.current = hovered; }, [hovered]);

  useEffect(() => {
    if (sleeping) {
      wasSleeping.current = true;
      return;
    }
    const decide = behavior.current ??= createPipBehavior();
    let timer: number;
    const next = () => {
      const decision = decide(performance.now(), hover.current, attention.current, wasSleeping.current);
      wasSleeping.current = false;
      setBeat(decision);
      timer = window.setTimeout(next, decision.waitMs);
    };
    next();
    return () => window.clearTimeout(timer);
  }, [sleeping, attention]);

  return beat;
}
