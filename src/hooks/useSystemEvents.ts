import { useEffect } from "react";
import { tauriBridge } from "../services/tauriBridge";

interface SystemEventActions {
  showVolume: (pct: number, muted?: boolean) => void;
  setVolumeMuted: (muted: boolean) => void;
  setMicMuted: (muted: boolean, announce?: boolean) => void;
}

/** Keeps the island's audio state in sync with Windows. */
export function useSystemEvents({
  showVolume,
  setVolumeMuted,
  setMicMuted,
}: SystemEventActions) {
  useEffect(() => {
    let active = true;
    let receivedVolumeEvent = false;
    const unlisteners: Array<() => void> = [];
    const add = (listener: Promise<() => void>) => {
      void listener.then((unlisten) => {
        if (active) unlisteners.push(unlisten);
        else unlisten();
      }).catch(() => undefined);
    };

    add(tauriBridge.onVolumeChanged(({ volume_pct, muted }) => {
      if (!active) return;
      receivedVolumeEvent = true;
      showVolume(volume_pct, muted);
    }));
    void tauriBridge.isSpeakerMuted().then((muted) => {
      if (active && !receivedVolumeEvent) setVolumeMuted(muted);
    });
    let receivedMicEvent = false;
    add(tauriBridge.onMicStatusChanged(({ muted }) => {
      if (!active) return;
      receivedMicEvent = true;
      setMicMuted(muted);
    }));
    void tauriBridge.isMicrophoneMuted().then((muted) => {
      if (active && !receivedMicEvent) setMicMuted(muted, false);
    });

    return () => {
      active = false;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [setMicMuted, setVolumeMuted, showVolume]);
}
