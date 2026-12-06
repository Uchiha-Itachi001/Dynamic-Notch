import type { TrackColorTheme } from "../types/index.ts";

const HUE_BUCKETS = 15; // 24-degree buckets across 360 degrees

function rgbToHsl(rNorm: number, gNorm: number, bNorm: number): { h: number; s: number; l: number } {
  const max = Math.max(rNorm, gNorm, bNorm);
  const min = Math.min(rNorm, gNorm, bNorm);
  const l = (max + min) / 2;
  if (max === min) {
    return { h: 0, s: 0, l };
  }
  const delta = max - min;
  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h = 0;
  if (max === rNorm) {
    h = ((gNorm - bNorm) / delta + (gNorm < bNorm ? 6 : 0)) / 6;
  } else if (max === gNorm) {
    h = ((bNorm - rNorm) / delta + 2) / 6;
  } else {
    h = ((rNorm - gNorm) / delta + 4) / 6;
  }
  return { h: h * 360, s, l };
}

export function buildCoverTheme(hueDeg: number, satPct = 86): TrackColorTheme {
  const hue = ((Math.round(hueDeg) % 360) + 360) % 360;
  const sat = Math.max(66, Math.min(94, Math.round(satPct)));
  const topColor = `hsl(${hue}, ${Math.min(96, sat + 6)}%, 80%)`;
  const bottomColor = `hsl(${hue}, ${sat}%, 46%)`;
  return {
    waveColor: `hsl(${hue}, ${sat}%, 60%)`,
    waveGradient: `linear-gradient(180deg, ${topColor} 0%, ${bottomColor} 100%)`,
    waveGradientTop: topColor,
    waveGradientBottom: bottomColor,
    glowColor: `hsla(${hue}, ${sat}%, 60%, 0.48)`,
  };
}

export function pickDominantThemeFromRgba(rgba: Uint8ClampedArray): TrackColorTheme | null {
  if (!rgba || rgba.length < 4) return null;

  const bucketWeight = new Float64Array(HUE_BUCKETS);
  const bucketCos = new Float64Array(HUE_BUCKETS);
  const bucketSin = new Float64Array(HUE_BUCKETS);
  const bucketSat = new Float64Array(HUE_BUCKETS);
  let totalWeight = 0;

  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const alpha = rgba[i + 3];
    if (alpha < 180) continue;

    const { h, s, l } = rgbToHsl(rgba[i] / 255, rgba[i + 1] / 255, rgba[i + 2] / 255);
    if (l < 0.14 || l > 0.90 || s < 0.16) continue;

    const lScore = 1 - Math.abs(l - 0.52) * 1.4;
    const weight = s * s * Math.max(0.25, lScore);
    const bucket = Math.min(HUE_BUCKETS - 1, Math.floor((h / 360) * HUE_BUCKETS));
    const rad = (h * Math.PI) / 180;

    bucketWeight[bucket] += weight;
    bucketCos[bucket] += Math.cos(rad) * weight;
    bucketSin[bucket] += Math.sin(rad) * weight;
    bucketSat[bucket] += s * 100 * weight;
    totalWeight += weight;
  }

  if (totalWeight <= 0) return null;

  let bestBucket = 0;
  for (let b = 1; b < HUE_BUCKETS; b += 1) {
    if (bucketWeight[b] > bucketWeight[bestBucket]) {
      bestBucket = b;
    }
  }

  // Merge neighboring bucket circular vectors so hues straddling bucket boundaries stay accurate.
  let sumWeight = 0;
  let sumCos = 0;
  let sumSin = 0;
  let sumSat = 0;
  for (const offset of [-1, 0, 1]) {
    const idx = (bestBucket + offset + HUE_BUCKETS) % HUE_BUCKETS;
    const w = offset === 0 ? bucketWeight[idx] : bucketWeight[idx] * 0.45;
    sumWeight += w;
    sumCos += bucketCos[idx] * (offset === 0 ? 1 : 0.45);
    sumSin += bucketSin[idx] * (offset === 0 ? 1 : 0.45);
    sumSat += bucketSat[idx] * (offset === 0 ? 1 : 0.45);
  }

  if (sumWeight <= 0) return null;
  const avgHue = (Math.atan2(sumSin, sumCos) * 180) / Math.PI;
  const avgSat = sumSat / sumWeight;
  return buildCoverTheme(avgHue, Math.max(70, avgSat));
}
