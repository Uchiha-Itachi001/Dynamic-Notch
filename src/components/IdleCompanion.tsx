import { useRef, type CSSProperties } from "react";
import { usePipBehavior } from "../companion/usePipBehavior";
import { usePipAttention } from "../companion/usePipAttention";
import type { PipTheme } from "../services/companionSettings";
import "../styles/idle-companion.css";

export type { PipTheme };

export interface IdleCompanionProps {
  hovered: boolean;
  dragOver?: boolean;
  charging?: boolean;
  cpuHot?: boolean;
  theme?: PipTheme;
}

export function IdleCompanion({
  hovered,
  dragOver = false,
  charging = false,
  cpuHot = false,
  theme = "ios",
}: IdleCompanionProps) {
  const face = useRef<HTMLSpanElement>(null);
  const { attention, sleeping } = usePipAttention(face);
  const beat = usePipBehavior(hovered, sleeping, attention, { dragOver, charging, cpuHot });
  const motion = {
    "--pip-duration": `${beat.motionMs}ms`,
    "--pip-look": `${beat.direction * beat.reach}px`,
    "--pip-turn": `${beat.direction * 6}deg`,
    "--pip-tilt": `${beat.tiltDeg}deg`,
  } as CSSProperties;
  return (
    <span
      ref={face}
      className="idle-companion"
      data-pip-theme={theme}
      data-sleeping={sleeping}
      data-pip-mood={sleeping ? "sleeping" : beat.mood}
      role="img"
      aria-label={sleeping ? "Pip sleeping" : "Pip"}
    >
      <span className="idle-companion-look">
        <span key={beat.sequence} className="idle-companion-motion"
          data-pip-action={sleeping ? "sleep" : beat.action}
          data-looking={beat.direction < 0 ? "left" : "right"} data-waking={!sleeping && beat.waking} style={motion}>
          <span className="idle-companion-eye" />
          <span className="idle-companion-eye" />
        </span>
      </span>
      {sleeping && (
        <span className="idle-companion-dreams" aria-hidden="true">
          <span className="idle-companion-z">z</span>
          <span className="idle-companion-z">z</span>
          <span className="idle-companion-z">z</span>
        </span>
      )}
    </span>
  );
}
