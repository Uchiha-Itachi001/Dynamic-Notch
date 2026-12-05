import { useState, useEffect } from "react";
import { SystemMetrics } from "../types";
import { tauriBridge, type PowerStatus } from "../services/tauriBridge";

const DEFAULT_METRICS: SystemMetrics = {
  ram_percent: 42,
  total_ram_mb: 16384,
  used_ram_mb: 6880,
  cpu_percent: 15,
  battery_percent: 100,
  is_charging: true,
  has_battery: true,
  net_recv_speed_bps: 0,
  net_sent_speed_bps: 0,
  net_recv_formatted: "0 B/s",
  net_sent_formatted: "0 B/s",
  net_type: "unknown",
  gpu_percent: null,
  storage_used_gb: 220,
  storage_total_gb: 512,
  uptime_seconds: 0,
};

let currentMetrics: SystemMetrics = DEFAULT_METRICS;
const listeners = new Map<(metrics: SystemMetrics) => void, number>();
let fetching = false;
let pollTimer: number | null = null;
let activePollIntervalMs: number | null = null;

function metricsChanged(a: SystemMetrics, b: SystemMetrics): boolean {
  return (
    a.cpu_percent !== b.cpu_percent
    || a.ram_percent !== b.ram_percent
    || a.total_ram_mb !== b.total_ram_mb
    || a.used_ram_mb !== b.used_ram_mb
    || a.battery_percent !== b.battery_percent
    || a.is_charging !== b.is_charging
    || a.net_recv_speed_bps !== b.net_recv_speed_bps
    || a.net_sent_speed_bps !== b.net_sent_speed_bps
    || a.net_type !== b.net_type
    || a.storage_used_gb !== b.storage_used_gb
    || a.gpu_percent !== b.gpu_percent
  );
}

function desiredIntervalMs(): number | null {
  if (listeners.size === 0 || document.hidden) return null;
  let min = Infinity;
  for (const ms of listeners.values()) {
    if (ms < min) min = ms;
  }
  return min;
}

function scheduleNextPoll() {
  if (fetching || pollTimer !== null || activePollIntervalMs === null) return;
  pollTimer = window.setTimeout(() => {
    pollTimer = null;
    fetchAndUpdate();
  }, activePollIntervalMs);
}

function fetchAndUpdate() {
  if (fetching || activePollIntervalMs === null) return;
  fetching = true;
  void tauriBridge
    .getSystemMetrics()
    .then((metrics) => {
      const changed = metricsChanged(currentMetrics, metrics);
      currentMetrics = metrics;
      if (changed) {
        listeners.forEach((_, fn) => fn(metrics));
      }
    })
    .catch(console.error)
    .finally(() => {
      fetching = false;
      scheduleNextPoll();
    });
}

function syncPolling() {
  const nextInterval = desiredIntervalMs();
  if (activePollIntervalMs === nextInterval) return;

  const previousInterval = activePollIntervalMs;
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
  activePollIntervalMs = nextInterval;
  if (nextInterval !== null && (previousInterval === null || nextInterval < previousInterval)) fetchAndUpdate();
  scheduleNextPoll();
}

export function useSystemMetrics(enabled: boolean = true, intervalMs: number = 2000): SystemMetrics {
  const [metrics, setMetrics] = useState<SystemMetrics>(currentMetrics);

  useEffect(() => {
    if (!enabled) return;

    setMetrics(currentMetrics);
    if (listeners.size === 0) document.addEventListener("visibilitychange", syncPolling);
    listeners.set(setMetrics, intervalMs);
    syncPolling();

    return () => {
      listeners.delete(setMetrics);
      if (listeners.size === 0) document.removeEventListener("visibilitychange", syncPolling);
      syncPolling();
    };
  }, [enabled, intervalMs]);

  return metrics;
}

export function usePowerStatus(): PowerStatus | null {
  const [status, setStatus] = useState<PowerStatus | null>(null);

  useEffect(() => {
    let disposed = false;
    let timer: number;
    let unlisten: (() => void) | undefined;
    let revision = 0;
    const update = (next: PowerStatus) => {
      setStatus((previous) => previous?.battery_percent === next.battery_percent
        && previous.is_charging === next.is_charging && previous.has_battery === next.has_battery ? previous : next);
    };
    const poll = async () => {
      const snapshotRevision = revision;
      try {
        const next = await tauriBridge.getPowerStatus();
        if (!disposed && snapshotRevision === revision) update(next);
      } catch (error) {
        if (!disposed) console.error("Could not read power status:", error);
      } finally {
        // Windows notifications are the fast path. Poll slowly as a safety net when listening.
        if (!disposed) timer = window.setTimeout(poll, unlisten ? 30_000 : 5_000);
      }
    };
    const subscribe = async () => {
      try {
        const stop = await tauriBridge.onPowerStatusChanged((next) => {
          if (disposed) return;
          revision++;
          update(next);
        });
        if (disposed) stop();
        else unlisten = stop;
      } catch (error) {
        if (!disposed) console.error("Could not subscribe to power status:", error);
      }
      if (!disposed) void poll();
    };
    void subscribe();
    return () => {
      disposed = true;
      unlisten?.();
      window.clearTimeout(timer);
    };
  }, []);

  return status;
}
