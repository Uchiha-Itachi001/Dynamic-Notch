import { ReactNode, useLayoutEffect, useRef, useState } from "react";
import { isNotchStatusTransition, useNotchStatusMotion } from "../hooks/useNotchStatusMotion";

export type PageSlide = { from: "left" | "right" };

type ContentSnapshot = {
  key: string;
  children: ReactNode;
  slide: PageSlide | null;
  direction?: PageSlide["from"];
  width?: number;
  height?: number;
  top?: number;
};

// The shell stays mounted. Keep the departing content briefly inside its clip
// while unrelated destinations fade in. Media uses a stable key and a header
// that resizes with the shell, so compact/expanded states never replace it.
export function NotchContent({ stateKey, children, sharedMedia = false, sharedLayout = false, slide = null }: {
  stateKey: string; children: ReactNode; sharedMedia?: boolean; sharedLayout?: boolean; slide?: PageSlide | null;
}) {
  const currentRef = useRef<HTMLDivElement>(null);
  const outgoingRef = useRef<HTMLDivElement>(null);
  const statusMotionRef = useRef<HTMLDivElement>(null);
  useNotchStatusMotion(stateKey, currentRef, outgoingRef, statusMotionRef);
  const previous = useRef<ContentSnapshot>({ key: stateKey, children, slide });
  const [outgoing, setOutgoing] = useState<ContentSnapshot | null>(null);
  const changing = previous.current.key !== stateKey;
  const departing = changing ? previous.current : outgoing;
  // Keep the animation on its destination until that panel leaves. Clearing
  // the direction after a timeout would restart the default reveal animation.
  const direction = changing ? (previous.current.slide !== slide ? slide?.from : undefined) : previous.current.direction;

  useLayoutEffect(() => {
    if (previous.current.key !== stateKey) setOutgoing(previous.current);
    const panel = currentRef.current;
    previous.current = { key: stateKey, children, slide, direction, width: panel?.offsetWidth,
      height: panel?.offsetHeight, top: panel?.offsetTop };
  }, [stateKey, children, slide, direction]);

  useLayoutEffect(() => {
    if (!outgoing) return;
    const timeout = window.setTimeout(() => setOutgoing(null), direction ? 95 : 70);
    return () => window.clearTimeout(timeout);
  }, [outgoing, direction]);

  return (
    <div className="notch-content-clip" data-slide-from={direction}
      data-status-transition={departing && isNotchStatusTransition(departing.key, stateKey) ? "" : undefined}>
      {departing && departing.key !== stateKey && (
        <div key={departing.key} ref={outgoingRef} className="notch-content-outgoing" aria-hidden="true" inert
          style={{ width: departing.width, height: departing.height, top: departing.top }}>
          {departing.children}
        </div>
      )}
      <div key={stateKey} ref={currentRef} className={`notch-content-current ${sharedMedia ? "notch-content-current--media" : ""} ${sharedLayout ? "notch-content-current--shared" : ""}`}>
        {children}
      </div>
      <div key="status-motion" ref={statusMotionRef} className="notch-content-status-motion" aria-hidden="true" />
    </div>
  );
}
