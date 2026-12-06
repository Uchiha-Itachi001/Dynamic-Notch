import { useEffect } from "react";
import { DownloadActivity, tauriBridge } from "../services/tauriBridge";

interface SystemEventActions {
  showVolume: (pct: number, muted?: boolean) => void;
  setVolumeMuted: (muted: boolean) => void;
  setMicMuted: (muted: boolean, announce?: boolean) => void;
  showDownload: (data: {
    filename: string;
    downloadedBytes: number;
    totalBytes?: number | null;
    speedBps: number;
    paused: boolean;
  }) => void;
  dismissDownload: () => void;
}

/** Bridges Windows events into the island. Native payloads are the source of
 * truth: the UI never invents a download or radio state. */
export function useSystemEvents({
  showVolume,
  setVolumeMuted,
  setMicMuted,
  showDownload,
  dismissDownload,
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
    add(tauriBridge.onDownloadUpdated((download: DownloadActivity) => {
      if (!active) return;
      if (!download.active) {
        dismissDownload();
        return;
      }
      showDownload({
        filename: download.filename,
        downloadedBytes: download.downloaded_bytes,
        totalBytes: download.total_bytes,
        speedBps: download.speed_bps,
        paused: download.paused,
      });
    }));

    return () => {
      active = false;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [dismissDownload, setMicMuted, setVolumeMuted, showDownload, showVolume]);
}
