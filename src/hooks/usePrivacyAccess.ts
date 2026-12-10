import { useEffect, useRef, useState } from "react";
import { tauriBridge } from "../services/tauriBridge";
import {
  EMPTY_PRIVACY_STATE,
  detectPrivacyActivation,
  isPrivacyEqual,
  normalizePrivacyState,
  type PrivacySensor,
} from "../services/privacyMonitor";
import type { PrivacyAccessState } from "../types";

export function usePrivacyAccess(
  onActivated: (sensors: PrivacySensor[], state: PrivacyAccessState) => void,
  onUpdated: (state: PrivacyAccessState) => void,
) {
  const [privacy, setPrivacy] = useState<PrivacyAccessState>(EMPTY_PRIVACY_STATE);
  const prevRef = useRef<PrivacyAccessState>(EMPTY_PRIVACY_STATE);
  const onActivatedRef = useRef(onActivated);
  const onUpdatedRef = useRef(onUpdated);
  onActivatedRef.current = onActivated;
  onUpdatedRef.current = onUpdated;

  useEffect(() => {
    let active = true;
    let receivedEvent = false;
    let unlisten: (() => void) | null = null;

    const applyNext = (raw: PrivacyAccessState) => {
      if (!active) return;
      const next = normalizePrivacyState(raw);
      const prev = prevRef.current;
      if (isPrivacyEqual(prev, next)) return;
      prevRef.current = next;
      setPrivacy(next);
      const activated = detectPrivacyActivation(prev, next);
      if (activated) {
        onActivatedRef.current(activated, next);
      } else {
        onUpdatedRef.current(next);
      }
    };

    void tauriBridge.onPrivacyAccessChanged((state) => {
      receivedEvent = true;
      applyNext(state);
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    }).catch(() => undefined);

    void tauriBridge.getPrivacyAccessState().then((state) => {
      if (!receivedEvent) applyNext(state);
    });

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, []);

  return privacy;
}
