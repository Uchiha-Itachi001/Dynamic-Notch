const lensCache = new Map<string, string>();

function roundRectSdf(px: number, py: number, hw: number, hh: number, r: number) {
  const qx = Math.abs(px) - (hw - r);
  const qy = Math.abs(py) - (hh - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

/**
 * Generates an sRGB RGBA displacement map for SVG feDisplacementMap.
 * Flat interior pixels stay strictly neutral (128, 128) while the outer bezel
 * bends samples inward along the rounded-rect normal to mimic convex lensing.
 */
export function computeLensDisplacementMap(
  width: number,
  height: number,
  radius: number,
  bezel: number,
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  const hw = width / 2;
  const hh = height / 2;
  const clampedR = Math.min(radius, hw, hh);
  const safeBezel = Math.max(1, Math.min(bezel, clampedR));
  const eps = 0.5;

  for (let y = 0; y < height; y++) {
    const py = y + 0.5 - hh;
    for (let x = 0; x < width; x++) {
      const px = x + 0.5 - hw;
      const depth = -roundRectSdf(px, py, hw, hh, clampedR);
      const offset = (y * width + x) * 4;
      let red = 128;
      let green = 128;

      if (depth > 0 && depth < safeBezel) {
        const t = depth / safeBezel;
        const mag = Math.pow(1 - t, 1.9);
        const gx = roundRectSdf(px + eps, py, hw, hh, clampedR) - roundRectSdf(px - eps, py, hw, hh, clampedR);
        const gy = roundRectSdf(px, py + eps, hw, hh, clampedR) - roundRectSdf(px, py - eps, hw, hh, clampedR);
        const len = Math.hypot(gx, gy) || 1;
        const nx = gx / len;
        const ny = gy / len;
        red = Math.max(0, Math.min(255, Math.round(128 - nx * mag * 127)));
        green = Math.max(0, Math.min(255, Math.round(128 - ny * mag * 127)));
      }

      data[offset] = red;
      data[offset + 1] = green;
      data[offset + 2] = 128;
      data[offset + 3] = 255;
    }
  }

  return data;
}

export function buildLiquidLensDataUrl(
  width: number,
  height: number,
  radius: number,
  bezel: number,
): string {
  const key = `${width}x${height}:${radius}:${bezel}`;
  const cached = lensCache.get(key);
  if (cached) return cached;
  if (typeof document === "undefined") return "";

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const image = ctx.createImageData(width, height);
  image.data.set(computeLensDisplacementMap(width, height, radius, bezel));
  ctx.putImageData(image, 0, 0);
  const url = canvas.toDataURL("image/png");
  lensCache.set(key, url);
  return url;
}
