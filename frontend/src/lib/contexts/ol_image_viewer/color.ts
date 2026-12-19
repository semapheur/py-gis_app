export type RGB = [number, number, number];

export interface HSL {
  h: number | null;
  s: number;
  l: number;
}

export interface OKLCH {
  l: number;
  c: number;
  h: number | null;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

const srgbToLinear = (c: number) => {
  const x = clamp01(c);
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
};

/**
 * Convert normalized display-referred sRGB [0..1] to HSL.
 * Hue is returned in degrees [0, 360) or null when achromatic.
 */
export function srgbToHsl(rgb: RGB): HSL {
  const r = clamp01(rgb[0]);
  const g = clamp01(rgb[1]);
  const b = clamp01(rgb[2]);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;

  if (d < 1e-6) {
    return { h: null, s: 0, l };
  }

  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) {
    h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  } else if (max === g) {
    h = ((b - r) / d + 2) * 60;
  } else {
    h = ((r - g) / d + 4) * 60;
  }

  return { h: h % 360, s, l };
}

/**
 * Convert normalized display-referred sRGB [0..1] to perceptual OKLCH
 * (Björn Ottosson's OKLab formulation). Hue is null when achromatic.
 */
export function srgbToOklch(rgb: RGB): OKLCH {
  const r = srgbToLinear(rgb[0]);
  const g = srgbToLinear(rgb[1]);
  const b = srgbToLinear(rgb[2]);

  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const l = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const bb = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;

  const c = Math.sqrt(a * a + bb * bb);
  if (c < 1e-4) {
    return { l: clamp01(l), c: 0, h: null };
  }

  let h = (Math.atan2(bb, a) * 180) / Math.PI;
  if (h < 0) h += 360;

  return { l: clamp01(l), c, h };
}
