import { Mic, MicOff, Navigation, Video } from "lucide-react";
import type { PrivacyAccessState } from "../types";
import { activePrivacySensors, formatAppList } from "../services/privacyMonitor";

export function PrivacyBadge({
  kind,
  muted = false,
  size = "sm",
}: {
  kind: "camera" | "mic" | "location";
  muted?: boolean;
  size?: "pill" | "sm" | "md" | "lg";
}) {
  const iconSize = size === "pill" ? 10.5 : size === "sm" ? 11.5 : size === "md" ? 13.5 : 15;
  const variant = kind === "camera" ? "camera" : kind === "location" ? "location" : muted ? "mic-muted" : "mic";
  return (
    <span
      className={`notch-privacy-badge notch-privacy-badge--${size} notch-privacy-badge--${variant}`}
      aria-hidden="true"
    >
      {kind === "camera" ? (
        <Video size={iconSize} strokeWidth={2.3} color="#ffffff" />
      ) : kind === "location" ? (
        <Navigation size={iconSize} strokeWidth={2.3} color="#ffffff" fill="#ffffff" />
      ) : muted ? (
        <MicOff size={iconSize} strokeWidth={2.3} color="#ffffff" />
      ) : (
        <Mic size={iconSize} strokeWidth={2.3} color="#ffffff" />
      )}
    </span>
  );
}

export function PrivacyBadgeStack({
  privacy,
  micMuted,
  size = "lg",
}: {
  privacy: PrivacyAccessState;
  micMuted: boolean;
  size?: "pill" | "sm" | "md" | "lg";
}) {
  const sensors = activePrivacySensors(privacy);
  return (
    <span className={`notch-privacy-stack notch-privacy-stack--${size}`}>
      {sensors.map((kind) => (
        <PrivacyBadge
          key={kind}
          kind={kind}
          muted={kind === "mic" && micMuted}
          size={size}
        />
      ))}
    </span>
  );
}

export function PrivacyExpandedCard({
  privacy,
  micMuted,
  onToggleMicMute,
}: {
  privacy: PrivacyAccessState;
  micMuted: boolean;
  onToggleMicMute: () => void;
}) {
  return (
    <div
      className="notch-privacy-card"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="notch-privacy-rows">
        {privacy.camera_active && (
          <div className="notch-privacy-row">
            <PrivacyBadge kind="camera" size="md" />
            <div className="notch-privacy-row-text">
              <strong>Camera</strong>
              <span>{formatAppList(privacy.camera_apps, "In use by a desktop app")}</span>
            </div>
            <span className="notch-privacy-state-tag notch-privacy-state-tag--camera">ON</span>
          </div>
        )}
        {privacy.mic_active && (
          <div className="notch-privacy-row">
            <PrivacyBadge kind="mic" muted={micMuted} size="md" />
            <div className="notch-privacy-row-text">
              <strong>Microphone</strong>
              <span>{formatAppList(privacy.mic_apps, "In use by a desktop app")}</span>
            </div>
            <button
              type="button"
              className={`notch-privacy-mute-btn ${micMuted ? "notch-privacy-mute-btn--muted" : ""}`}
              onClick={onToggleMicMute}
              aria-pressed={micMuted}
            >
              {micMuted ? "Unmute" : "Mute"}
            </button>
          </div>
        )}
        {privacy.location_active && (
          <div className="notch-privacy-row">
            <PrivacyBadge kind="location" size="md" />
            <div className="notch-privacy-row-text">
              <strong>Location</strong>
              <span>{formatAppList(privacy.location_apps, "Accessed by a desktop app")}</span>
            </div>
            <span className="notch-privacy-state-tag notch-privacy-state-tag--location">USED</span>
          </div>
        )}
      </div>
    </div>
  );
}
