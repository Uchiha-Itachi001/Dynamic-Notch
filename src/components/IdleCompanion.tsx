import { useRef, type CSSProperties } from "react";
import { usePipBehavior } from "../companion/usePipBehavior";
import { usePipAttention } from "../companion/usePipAttention";
import { PIP_UNPLUG_TIMING } from "../companion/behavior";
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
  const { attention, sleeping: inactive } = usePipAttention(face);
  const { beat, sleeping } = usePipBehavior(hovered, inactive, attention, { dragOver, charging, cpuHot });
  const unplugging = !sleeping && beat.action === "unplugged";
  const motion = {
    "--pip-duration": `${beat.motionMs}ms`,
    "--pip-look": `${beat.direction * beat.reach}px`,
    "--pip-turn": `${beat.direction * 6}deg`,
    "--pip-tilt": `${beat.tiltDeg}deg`,
    ...(unplugging && {
      "--pip-unplug-cross-ms": `${PIP_UNPLUG_TIMING.crossMs}ms`,
      "--pip-unplug-return-delay": `${PIP_UNPLUG_TIMING.crossMs + PIP_UNPLUG_TIMING.blankMs}ms`,
      "--pip-unplug-reopen-ms": `${PIP_UNPLUG_TIMING.reopenMs}ms`,
    }),
  } as CSSProperties;
  return (
    <span
      ref={face}
      className="idle-companion"
      data-pip-theme={theme}
      data-sleeping={sleeping}
      data-pip-mood={sleeping ? "sleeping" : beat.mood}
      role="img"
      aria-label={sleeping ? "Pip sleeping" : unplugging ? "Pip unplugged" : "Pip"}
    >
      <span className="idle-companion-look">
        <span key={beat.sequence} className="idle-companion-motion"
          data-pip-action={sleeping ? "sleep" : beat.action}
          data-looking={beat.direction < 0 ? "left" : "right"} data-waking={!sleeping && beat.waking} style={motion}>
          {[0, 1].map((eye) => (
            <span key={eye} className="idle-companion-eye">
              {unplugging && <span className="idle-companion-unplug-cross" />}
            </span>
          ))}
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
