import { useState } from "react";
import { ArrowDown, ArrowUp, BatteryCharging, Ellipsis, EthernetPort, GlobeLock, Network, Power, Settings, Wifi, WifiOff } from "lucide-react";
import { useMinuteClock } from "../hooks/useMinuteClock";
import { getBatteryColor } from "../services/notchFormatters";
import type { PowerStatus } from "../services/tauriBridge";
import type { SystemMetrics } from "../types";
import { ToolBadge } from "./NotchTools";
import "../styles/notch-dashboard.css";

const clockFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });

function DashboardBattery({ status }: { status: PowerStatus | null }) {
  if (!status?.has_battery) return null;
  const percent = loadPercent(status.battery_percent);
  if (percent === null || status.battery_percent > 100) return null;

  const label = `${percent}% battery${status.is_charging ? ", charging" : ""}`;
  const color = getBatteryColor(percent, status.is_charging);
  return (
    <span className="notch-dashboard-battery" data-notch-status="battery" role="img" aria-label={label} data-tooltip={label}>
      {status.is_charging ? <BatteryCharging size={17} style={{ color }} aria-hidden="true" /> : (
        <svg width="17" height="12" viewBox="0 0 17 12" style={{ color }} aria-hidden="true">
          <rect x="0.75" y="2.25" width="13" height="7.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <path d="M15.5 4.75v2.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <rect x="2.25" y="3.75" width={percent * 0.1} height="4.5" rx="0.6" fill="currentColor" />
        </svg>
      )}
      {percent}%
    </span>
  );
}

function DashboardClock({ powerStatus }: { powerStatus: PowerStatus | null }) {
  const date = useMinuteClock();
  const parts = clockFormat.formatToParts(date);
  const digits = parts.filter(({ type }) => type !== "dayPeriod").map(({ value }) => value).join("").trim();
  const period = parts.find(({ type }) => type === "dayPeriod")?.value;

  return (
    <div className="notch-dashboard-clock">
      <time dateTime={date.toISOString()} aria-label={clockFormat.format(date)}>
        <span data-notch-status="time">{digits}</span>{period && <small data-notch-status="period">{period}</small>}
      </time>
      <div className="notch-dashboard-clock-details">
        <span className="notch-dashboard-date">{dateFormat.format(date)}</span>
        <DashboardBattery status={powerStatus} />
      </div>
    </div>
  );
}

const hardware = [
  { key: "cpu", label: "CPU", radius: 49 },
  { key: "gpu", label: "GPU", radius: 39 },
  { key: "ram", label: "Memory", radius: 29 },
] as const;
type HardwareKey = typeof hardware[number]["key"];

const dialCenter = 56;

const networkIndicators: Record<string, { icon: typeof Wifi; label: string }> = {
  wifi: { icon: Wifi, label: "Wi-Fi" },
  ethernet: { icon: EthernetPort, label: "Ethernet" },
  other: { icon: Network, label: "Connected" },
  limited: { icon: GlobeLock, label: "Limited internet" },
  offline: { icon: WifiOff, label: "Offline" },
  unknown: { icon: Ellipsis, label: "Network status unavailable" },
};

function ringPath(radius: number) {
  const bottom = dialCenter + radius * Math.sqrt(3) / 2;
  return `M ${dialCenter - radius / 2} ${bottom} A ${radius} ${radius} 0 1 1 ${dialCenter + radius / 2} ${bottom}`;
}

function loadPercent(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(Math.max(0, Math.min(value, 100))) : null;
}

export function DashboardPanel({ metrics, powerStatus, expandOnHover, onToggleHover, onSettings, onExit }: {
  metrics: SystemMetrics;
  powerStatus: PowerStatus | null;
  expandOnHover: boolean;
  onToggleHover: () => void;
  onSettings: () => void;
  onExit: () => void;
}) {
  const [highlighted, setHighlighted] = useState<HardwareKey | null>(null);
  const usage = {
    cpu: loadPercent(metrics.cpu_percent),
    gpu: loadPercent(metrics.gpu_percent),
    ram: loadPercent(metrics.ram_percent),
  };
  const netType = metrics.net_type.toLowerCase();
  const connection = netType === "disconnected" || netType === "none" ? "offline" : netType;
  const { icon: ConnectionIcon, label: connectionLabel } = networkIndicators[connection] ?? networkIndicators.unknown;

  return (
    <section className="notch-expanded-settings-card notch-dashboard" aria-label="Dashboard"
      onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
      <header className="notch-dashboard-header">
        <div className="notch-dashboard-heading">
          <ToolBadge page="dashboard" size="md" />
          <h2>Dashboard</h2>
        </div>
        <div className="notch-dashboard-actions">
          <button type="button" className="apple-action-icon notch-dashboard-hover"
            onClick={onToggleHover} data-tooltip="Expand on hover" aria-label="Hover Expand" aria-pressed={expandOnHover}>
            Hover
          </button>
          <button type="button" className="apple-action-icon apple-settings-action"
            onClick={onSettings} data-tooltip="Settings" aria-label="Settings"><Settings size={13} /></button>
          <button type="button" className="apple-exit-icon"
            onClick={onExit} data-tooltip="Exit App" aria-label="Exit App"><Power size={13} /></button>
        </div>
      </header>

      <div className="notch-dashboard-main">
        <div className="notch-dashboard-dial">
          <svg viewBox="0 0 112 112" className="notch-dashboard-rings" aria-hidden="true">
            {hardware.map(({ key, radius }) => {
              const path = ringPath(radius);
              return (
                <g key={key} data-metric={key} data-muted={highlighted !== null && highlighted !== key}
                  onPointerEnter={() => setHighlighted(key)} onPointerLeave={() => setHighlighted(null)}>
                  <path d={path} className="notch-dashboard-ring-track" />
                  {(usage[key] ?? 0) > 0 && <path d={path} pathLength={100}
                    className="notch-dashboard-ring-value" strokeDasharray="100 100"
                    strokeDashoffset={100 - (usage[key] ?? 0)} />}
                  <path d={path} className="notch-dashboard-ring-hit" />
                </g>
              );
            })}
          </svg>
          <div className="notch-dashboard-connection" role="img" aria-label={connectionLabel}
            data-connection={connection}>
            <ConnectionIcon size={22} strokeWidth={2} aria-hidden="true" />
          </div>
        </div>
        <div className="notch-dashboard-readings">
          <DashboardClock powerStatus={powerStatus} />
          <dl className="notch-dashboard-hardware" aria-label="Hardware usage">
            {hardware.map(({ key, label }) => (
              <div key={key} className="notch-dashboard-stat" data-metric={key} data-active={highlighted === key}
                onPointerEnter={() => setHighlighted(key)} onPointerLeave={() => setHighlighted(null)}>
                <dt>{label}</dt>
                <dd data-tooltip={key === "ram" ? `${(metrics.used_ram_mb / 1024).toFixed(1)} GB used` : undefined}>
                  {usage[key] === null ? <span aria-label={`${label} usage unavailable`}>—</span> : <strong>{usage[key]}%</strong>}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>

      <section className="notch-dashboard-network" aria-label="Network">
        <dl className="notch-dashboard-speeds">
          <div data-direction="down">
            <dt><ArrowDown size={11} aria-hidden="true" />Download</dt>
            <dd>{metrics.net_recv_formatted || "0 B/s"}</dd>
          </div>
          <div data-direction="up">
            <dt><ArrowUp size={11} aria-hidden="true" />Upload</dt>
            <dd>{metrics.net_sent_formatted || "0 B/s"}</dd>
          </div>
        </dl>
      </section>
    </section>
  );
}
