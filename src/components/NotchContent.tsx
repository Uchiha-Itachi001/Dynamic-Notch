import { ReactNode, useLayoutEffect, useRef, useState } from "react";

// The shell stays mounted. Keep the departing content briefly inside its clip
// while the destination fades in at its final layout size (no stretched text).
export function NotchContent({ stateKey, children }: { stateKey: string; children: ReactNode }) {
  const currentRef = useRef<HTMLDivElement>(null);
  const previous = useRef({ key: stateKey, children, width: 0, height: 0 });
  const [outgoing, setOutgoing] = useState<typeof previous.current | null>(null);

  useLayoutEffect(() => {
    if (previous.current.key !== stateKey) setOutgoing(previous.current);
    const rect = currentRef.current?.getBoundingClientRect();
    previous.current = { key: stateKey, children, width: rect?.width ?? 0, height: rect?.height ?? 0 };
  }, [stateKey, children]);

  useLayoutEffect(() => {
    if (!outgoing) return;
    const timeout = window.setTimeout(() => setOutgoing(null), 140);
    return () => window.clearTimeout(timeout);
  }, [outgoing]);

  return (
    <div className="notch-content-clip">
      {outgoing && (
        <div key={`out-${outgoing.key}`} className="notch-content-outgoing" aria-hidden="true" inert
          style={{ width: outgoing.width, height: outgoing.height }}>
          {outgoing.children}
        </div>
      )}
      <div key={stateKey} ref={currentRef} className="notch-content-current">
        {children}
      </div>
    </div>
  );
}
