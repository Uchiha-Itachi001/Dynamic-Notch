export type ConnectionKind = "wifi" | "ethernet" | "other" | "limited" | "offline" | "unknown";

export interface SpeedSample {
  recv: number;
  sent: number;
}

export interface MatrixDot {
  x: number;
  y: number;
  lit: boolean;
  accent: boolean;
}

export interface NetworkMatrixColumn {
  downLit: number;
  upLit: number;
}

const KB = 1024;
const MB = 1024 * KB;
const GB = 1024 * MB;

const GLYPHS: Record<string, readonly string[]> = {
  "0": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["01110", "10001", "00001", "00110", "00001", "10001", "01110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  ":": ["0", "0", "1", "0", "1", "0", "0"],
  "-": ["000", "000", "000", "111", "000", "000", "000"],
};

function sanitizeRate(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export function clampPercent(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.round(Math.max(0, Math.min(100, value)));
}

export function countLitSegments(percent: number | null | undefined, total: number): number {
  const safe = clampPercent(percent);
  if (safe === null || safe <= 0 || total <= 0) return 0;
  return Math.min(total, Math.max(1, Math.round((safe / 100) * total)));
}

export function buildDotMatrix(text: string): { cols: number; rows: number; dots: MatrixDot[] } {
  const rows = 7;
  const dots: MatrixDot[] = [];
  let offsetX = 0;
  const chars = [...text];

  chars.forEach((char, index) => {
    const glyph = GLYPHS[char];
    if (!glyph) return;
    if (index > 0 && offsetX > 0) offsetX += 1;
    const width = glyph[0].length;
    const accent = char === ":";

    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < width; x += 1) {
        dots.push({
          x: offsetX + x,
          y,
          lit: glyph[y][x] === "1",
          accent,
        });
      }
    }
    offsetX += width;
  });

  return { cols: offsetX, rows, dots };
}

export function splitSpeed(bytesPerSec: number): { value: string; unit: string } {
  const safe = sanitizeRate(bytesPerSec);
  if (safe >= GB) {
    const val = safe / GB;
    return { value: val >= 10 ? val.toFixed(0) : val.toFixed(1), unit: "GB/s" };
  }
  if (safe >= MB) {
    const val = safe / MB;
    return { value: val >= 10 ? val.toFixed(0) : val.toFixed(1), unit: "MB/s" };
  }
  if (safe >= KB) {
    return { value: String(Math.round(safe / KB)), unit: "KB/s" };
  }
  return { value: String(Math.round(safe)), unit: "B/s" };
}

export function normalizeConnection(netType: string | null | undefined): ConnectionKind {
  const raw = (netType ?? "").trim().toLowerCase();
  if (raw === "disconnected" || raw === "none") return "offline";
  if (raw === "wifi" || raw === "ethernet" || raw === "other" || raw === "limited") return raw;
  return "unknown";
}

export function pushSpeedSample(
  history: readonly SpeedSample[],
  recvBps: number,
  sentBps: number,
  maxSamples = 18,
): SpeedSample[] {
  const next: SpeedSample = {
    recv: sanitizeRate(recvBps),
    sent: sanitizeRate(sentBps),
  };
  const limit = Math.max(2, maxSamples);
  const start = Math.max(0, history.length + 1 - limit);
  return [...history.slice(start), next];
}

function litRows(value: number, ceiling: number, rows: number): number {
  const safe = sanitizeRate(value);
  if (safe <= 0 || rows <= 0 || ceiling <= 0) return 0;
  return Math.min(rows, Math.max(1, Math.round((safe / ceiling) * rows)));
}

export function buildNetworkMatrix(
  samples: readonly SpeedSample[],
  columns = 18,
  downRows = 4,
  upRows = 2,
  minCeilingBps = 16 * KB,
): { cols: NetworkMatrixColumn[]; peakBps: number } {
  const trimmed = samples.slice(-columns);
  const maxRecv = trimmed.reduce((max, sample) => Math.max(max, sanitizeRate(sample.recv)), 0);
  const maxSent = trimmed.reduce((max, sample) => Math.max(max, sanitizeRate(sample.sent)), 0);
  const peakBps = Math.max(maxRecv, maxSent);
  const downCeiling = Math.max(minCeilingBps, maxRecv);
  const upCeiling = Math.max(minCeilingBps, maxSent);

  const pad = Math.max(0, columns - trimmed.length);
  const cols: NetworkMatrixColumn[] = [];
  for (let i = 0; i < pad; i += 1) {
    cols.push({ downLit: 0, upLit: 0 });
  }
  for (const sample of trimmed) {
    cols.push({
      downLit: litRows(sample.recv, downCeiling, downRows),
      upLit: litRows(sample.sent, upCeiling, upRows),
    });
  }

  return { cols, peakBps };
}

export function formatStorageSummary(
  usedGb: number | undefined,
  totalGb: number | undefined,
): { percent: number; label: string } | null {
  if (
    typeof usedGb !== "number"
    || typeof totalGb !== "number"
    || !Number.isFinite(usedGb)
    || !Number.isFinite(totalGb)
    || totalGb <= 0
  ) {
    return null;
  }
  const percent = clampPercent((usedGb / totalGb) * 100);
  if (percent === null) return null;
  return { percent, label: `C: ${percent}%` };
}
