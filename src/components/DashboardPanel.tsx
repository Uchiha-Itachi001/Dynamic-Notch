import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Plug, Power, Settings, Zap } from "lucide-react";
import { useMinuteClock } from "../hooks/useMinuteClock";
import {
  buildDotMatrix,
  buildNetworkMatrix,
  clampPercent,
  countLitSegments,
  formatStorageSummary,
  normalizeConnection,
  pushSpeedSample,
  splitSpeed,
  type ConnectionKind,
  type SpeedSample,
} from "../services/dashboardModel";
import type { PowerStatus } from "../services/tauriBridge";
import type { SystemMetrics } from "../types";
import { ToolBadge } from "./NotchTools";
import "../styles/notch-dashboard.css";

const clockFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });

const SYSTEM_SEGMENTS = 20;
const BATTERY_SEGMENTS = 10;
const NET_COLUMNS = 18;
const NET_DOWN_ROWS = 4;
const NET_UP_ROWS = 2;
const HISTORY_STALE_MS = 60_000;

let recentSamples: SpeedSample[] = [];
let lastSampleAt = 0;

function recordNetworkSample(recvBps: number, sentBps: number): SpeedSample[] {
  const now = Date.now();
  if (now - lastSampleAt > HISTORY_STALE_MS) {
    recentSamples = [];
  }
  lastSampleAt = now;
  recentSamples = pushSpeedSample(recentSamples, recvBps, sentBps, NET_COLUMNS);
  return recentSamples;
}

const connectionLabels: Record<ConnectionKind, string> = {
  wifi: "WI-FI",
  ethernet: "ETH",
  other: "LINK",
  limited: "LIMITED",
  offline: "OFFLINE",
  unknown: "NET",
};

const hardwareRows = [
  { key: "cpu", label: "CPU" },
  { key: "gpu", label: "GPU" },
  { key: "ram", label: "RAM" },
] as const;

function DotMatrixClock({ digits, label }: { digits: string; label: string }) {
  const matrix = useMemo(() => buildDotMatrix(digits), [digits]);
  const cols = Math.max(1, matrix.cols);
  return (
    <div className="nd-dot-clock" data-notch-status="time" role="img" aria-label={label}>
      <svg
        viewBox={`0 0 ${cols} ${matrix.rows}`}
        className="nd-dot-clock-svg"
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
      >
        {matrix.dots.map((dot, index) => (
          <circle
            key={index}
            cx={dot.x + 0.5}
            cy={dot.y + 0.5}
            r={0.39}
            className={
              dot.lit
                ? dot.accent
                  ? "nd-dot nd-dot--accent"
                  : "nd-dot nd-dot--lit"
                : "nd-dot nd-dot--off"
            }
          />
        ))}
      </svg>
    </div>
  );
}

function DashboardPower({ status }: { status: PowerStatus | null }) {
  if (!status?.has_battery) {
    return (
      <div className="nd-power nd-power--ac">
        <Plug size={11} aria-hidden="true" />
        <span>AC POWER</span>
      </div>
    );
  }
  const percent = clampPercent(status.battery_percent);
  if (percent === null || status.battery_percent > 100) return null;

  const lit = countLitSegments(percent, BATTERY_SEGMENTS);
  const low = !status.is_charging && percent <= 20;
  const label = `${percent}% battery${status.is_charging ? ", charging" : ""}`;

  return (
    <div className="nd-power" data-low={low} data-charging={status.is_charging} data-tooltip={label}>
      <div className="nd-power-bar" aria-hidden="true">
        {Array.from({ length: BATTERY_SEGMENTS }, (_, idx) => (
          <span key={idx} className={idx < lit ? "is-lit" : undefined} />
        ))}
      </div>
      <span className="nd-power-readout" data-notch-status="battery" role="img" aria-label={label}>
        {status.is_charging && <Zap size={10} fill="currentColor" aria-hidden="true" />}
        {percent}%
      </span>
    </div>
  );
}

function DashboardClockTile({ powerStatus }: { powerStatus: PowerStatus | null }) {
  const date = useMinuteClock();
  const parts = clockFormat.formatToParts(date);
  const digits = parts.filter(({ type }) => type !== "dayPeriod").map(({ value }) => value).join("").trim();
  const period = parts.find(({ type }) => type === "dayPeriod")?.value;

  return (
    <section className="nd-tile nd-clock-tile" aria-label="Time and power">
      <div className="nd-tile-head">
        <span>{dateFormat.format(date).toUpperCase()}</span>
        {period && (
          <span className="nd-period" data-notch-status="period">
            {period.toUpperCase()}
          </span>
        )}
      </div>
      <time dateTime={date.toISOString()} className="nd-clock-frame">
        <DotMatrixClock digits={digits} label={clockFormat.format(date)} />
      </time>
      <DashboardPower status={powerStatus} />
    </section>
  );
}

function NetworkDotMatrix({ cols }: { cols: { downLit: number; upLit: number }[] }) {
  const totalRows = NET_DOWN_ROWS + NET_UP_ROWS;
  const gapY = 0.55;
  const height = totalRows + gapY;

  return (
    <svg
      viewBox={`0 0 ${NET_COLUMNS} ${height}`}
      className="nd-net-matrix"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      <line x1="0" y1={NET_DOWN_ROWS + gapY / 2} x2={NET_COLUMNS} y2={NET_DOWN_ROWS + gapY / 2} className="nd-net-axis" />
      {cols.map((col, colIndex) => (
        <g key={colIndex}>
          {Array.from({ length: NET_DOWN_ROWS }, (_, row) => {
            const level = NET_DOWN_ROWS - row;
            const lit = level <= col.downLit;
            return (
              <circle
                key={`d-${row}`}
                cx={colIndex + 0.5}
                cy={row + 0.5}
                r={0.34}
                className={lit ? "nd-net-dot nd-net-dot--down" : "nd-net-dot nd-net-dot--off"}
              />
            );
          })}
          {Array.from({ length: NET_UP_ROWS }, (_, row) => {
            const level = row + 1;
            const lit = level <= col.upLit;
            return (
              <circle
                key={`u-${row}`}
                cx={colIndex + 0.5}
                cy={NET_DOWN_ROWS + gapY + row + 0.5}
                r={0.34}
                className={lit ? "nd-net-dot nd-net-dot--up" : "nd-net-dot nd-net-dot--off"}
              />
            );
          })}
        </g>
      ))}
    </svg>
  );
}

export function DashboardPanel({ metrics, powerStatus, expandOnHover, onToggleHover, onSettings, onExit }: {
  metrics: SystemMetrics;
  powerStatus: PowerStatus | null;
  expandOnHover: boolean;
  onToggleHover: () => void;
  onSettings: () => void;
  onExit: () => void;
}) {
  const [samples, setSamples] = useState<SpeedSample[]>(() => recentSamples);

  useEffect(() => {
    setSamples(recordNetworkSample(metrics.net_recv_speed_bps, metrics.net_sent_speed_bps));
  }, [metrics]);

  const usage = {
    cpu: clampPercent(metrics.cpu_percent),
    gpu: clampPercent(metrics.gpu_percent),
    ram: clampPercent(metrics.ram_percent),
  };
  const connection = normalizeConnection(metrics.net_type);
  const connectionLabel = connectionLabels[connection];

  const down = splitSpeed(metrics.net_recv_speed_bps);
  const up = splitSpeed(metrics.net_sent_speed_bps);
  const netMatrix = buildNetworkMatrix(samples, NET_COLUMNS, NET_DOWN_ROWS, NET_UP_ROWS);
  const peak = splitSpeed(netMatrix.peakBps);
  const netMeta = connection === "offline"
    ? "NO LINK"
    : netMatrix.peakBps > 0
      ? `PEAK ${peak.value} ${peak.unit.toUpperCase()}`
      : "IDLE";

  const hasRamTotals = metrics.total_ram_mb > 0;
  const ramUsedGb = (metrics.used_ram_mb / 1024).toFixed(1);
  const ramTotalGb = (metrics.total_ram_mb / 1024).toFixed(0);
  const storage = formatStorageSummary(metrics.storage_used_gb, metrics.storage_total_gb);
  const freeStorageGb = storage && metrics.storage_used_gb != null && metrics.storage_total_gb != null
    ? Math.max(0, metrics.storage_total_gb - metrics.storage_used_gb)
    : null;
  const storageTooltip = storage && metrics.storage_used_gb != null && metrics.storage_total_gb != null
    ? `${metrics.storage_used_gb} / ${metrics.storage_total_gb} GB used on C:`
    : undefined;

  return (
    <section
      className="notch-expanded-settings-card notch-dashboard"
      aria-label="Dashboard"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <header className="nd-header">
        <div className="nd-heading">
          <ToolBadge page="dashboard" size="md" />
          <h2>DASHBOARD</h2>
          <i className="nd-signal-dot" aria-hidden="true" />
        </div>
        <div className="nd-actions">
          <button
            type="button"
            className="nd-hover-btn"
            onClick={onToggleHover}
            data-tooltip="Expand on hover"
            aria-label="Hover Expand"
            aria-pressed={expandOnHover}
          >
            HOVER
          </button>
          <button
            type="button"
            className="nd-icon-btn"
            onClick={onSettings}
            data-tooltip="Settings"
            aria-label="Settings"
          >
            <Settings size={13} />
          </button>
          <button
            type="button"
            className="nd-icon-btn nd-exit-btn"
            onClick={onExit}
            data-tooltip="Exit App"
            aria-label="Exit App"
          >
            <Power size={13} />
          </button>
        </div>
      </header>

      <div className="nd-bento">
        <DashboardClockTile powerStatus={powerStatus} />

        <section className="nd-tile nd-system-tile" aria-label="System telemetry">
          <div className="nd-tile-head">
            <span>SYSTEM</span>
            {storage && (
              <span className="nd-mono-meta" data-tooltip={storageTooltip}>
                {storage.label}
              </span>
            )}
          </div>

          <div className="nd-meters">
            {hardwareRows.map(({ key, label }) => {
              const value = usage[key];
              const lit = countLitSegments(value, SYSTEM_SEGMENTS);
              const hot = (value ?? 0) >= 80;
              const tooltip = key === "ram" && hasRamTotals
                ? `${ramUsedGb} / ${ramTotalGb} GB used`
                : value === null
                  ? `${label} usage unavailable`
                  : `${label} ${value}%`;
              return (
                <div key={key} className="nd-meter" data-hot={hot} data-tooltip={tooltip}>
                  <div className="nd-meter-top">
                    <span className="nd-meter-label">{label}</span>
                    <strong className="nd-meter-value">{value === null ? "--" : `${value}%`}</strong>
                  </div>
                  <div className="nd-segments" aria-hidden="true">
                    {Array.from({ length: SYSTEM_SEGMENTS }, (_, idx) => (
                      <span key={idx} className={idx < lit ? "is-lit" : undefined} />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          {(hasRamTotals || freeStorageGb !== null) && (
            <div className="nd-tile-foot">
              <span>{hasRamTotals ? `${ramUsedGb} / ${ramTotalGb}G RAM` : ""}</span>
              {freeStorageGb !== null && <span data-tooltip={storageTooltip}>{freeStorageGb}G FREE</span>}
            </div>
          )}
        </section>

        <section
          className="nd-tile nd-network-tile"
          data-connection={connection}
          aria-label={`Network ${connectionLabel}, download ${down.value} ${down.unit}, upload ${up.value} ${up.unit}`}
        >
          <div className="nd-tile-head">
            <span>NETWORK</span>
            <span className="nd-link-pill" data-connection={connection}>
              <i aria-hidden="true" />
              {connectionLabel}
            </span>
          </div>

          <dl className="nd-speeds">
            <div data-direction="down" data-tooltip={`Download: ${metrics.net_recv_formatted || "0 B/s"}`}>
              <dt><ArrowDown size={10} strokeWidth={2.7} aria-hidden="true" />DOWN</dt>
              <dd>
                <strong>{down.value}</strong>
                <small>{down.unit}</small>
              </dd>
            </div>
            <div data-direction="up" data-tooltip={`Upload: ${metrics.net_sent_formatted || "0 B/s"}`}>
              <dt><ArrowUp size={10} strokeWidth={2.7} aria-hidden="true" />UP</dt>
              <dd>
                <strong>{up.value}</strong>
                <small>{up.unit}</small>
              </dd>
            </div>
          </dl>

          <div className="nd-matrix-wrap">
            <NetworkDotMatrix cols={netMatrix.cols} />
            <span className="nd-matrix-meta">{netMeta}</span>
          </div>
        </section>
      </div>
    </section>
  );
}
