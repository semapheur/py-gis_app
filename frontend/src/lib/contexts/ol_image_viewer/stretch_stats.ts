import type { RadiometricParams } from "#lib/utils/types.js";

export const EBINS = 4096;
export const BINS = 256;
export const LUT_SIZE = 1024;
export const CHANNELS = 4; // R, G, B, luma

export type BoundsMode =
  "percentile" | "linear" | "sigma" | "histeq" | "sar_db" | "manual";

export interface BandStretch {
  min: number;
  max: number;
  mean: number;
  stddev: number;
  isLog: boolean;
}

export interface HistogramStatsOptions {
  boundsMode: BoundsMode;
  lowPercentile?: number;
  highPercentile?: number;
  sigmaMultiplier?: number;
  singleBand?: boolean;
  isComplex?: boolean;
  /** Value range mapped onto [0, bins) — defaults to [0, 1]. */
  domainMin?: number;
  domainMax?: number;
}

function percentileFromHist(
  hist: Uint32Array,
  offset: number,
  bins: number,
  total: number,
  percentile: number,
  domainMin: number,
  domainSpan: number,
): number {
  if (total <= 0) return domainMin;
  const clamped = Math.max(0, Math.min(100, percentile));
  const target = (clamped / 100) * total;
  let cumulative = 0;
  for (let b = 0; b < bins; b++) {
    cumulative += hist[offset + b];
    if (cumulative >= target) {
      return domainMin + ((b + 0.5) / bins) * domainSpan;
    }
  }
  return domainMin + domainSpan;
}

/**
 * Compute per-band stretch bounds and moments from a packed 4×bins histogram
 * (channel layout: R, G, B, luma). Works identically for WebGPU Pass E readback
 * and WebGL2 worker output.
 */
export function computeStatsFromHistogram(
  hist: Uint32Array,
  bins: number,
  options: HistogramStatsOptions,
): BandStretch[] {
  const {
    boundsMode,
    lowPercentile = 2,
    highPercentile = 98,
    sigmaMultiplier = 2.5,
    singleBand = false,
    isComplex = false,
    domainMin = 0,
    domainMax = 1,
  } = options;

  const domainSpan = Math.max(domainMax - domainMin, 1e-6);
  const bandCount = singleBand || isComplex ? 1 : 3;
  const bands: BandStretch[] = [];

  for (let ch = 0; ch < bandCount; ch++) {
    const offset = ch * bins;
    let total = 0;
    let firstBin = -1;
    let lastBin = -1;
    let sum = 0;
    let sumSq = 0;

    for (let b = 0; b < bins; b++) {
      const c = hist[offset + b];
      if (c === 0) continue;
      if (firstBin === -1) firstBin = b;
      lastBin = b;
      total += c;
      const v = domainMin + ((b + 0.5) / bins) * domainSpan;
      sum += v * c;
      sumSq += v * v * c;
    }

    if (total === 0) {
      bands.push({
        min: domainMin,
        max: domainMin + domainSpan,
        mean: domainMin + domainSpan * 0.5,
        stddev: 0,
        isLog: isComplex || boundsMode === "sar_db",
      });
      continue;
    }

    const mean = sum / total;
    const variance = Math.max(0, sumSq / total - mean * mean);
    const stddev = Math.sqrt(variance);
    const absMin = domainMin + (firstBin / bins) * domainSpan;
    const absMax = domainMin + ((lastBin + 1) / bins) * domainSpan;

    let min = absMin;
    let max = absMax;

    if (boundsMode === "linear") {
      min = absMin;
      max = absMax;
    } else if (boundsMode === "sigma") {
      const k = Math.max(0.1, sigmaMultiplier);
      min = Math.max(absMin, mean - k * stddev);
      max = Math.min(absMax, mean + k * stddev);
    } else {
      // percentile, histeq, sar_db default to percentile clipping for bounds
      min = percentileFromHist(
        hist,
        offset,
        bins,
        total,
        lowPercentile,
        domainMin,
        domainSpan,
      );
      max = percentileFromHist(
        hist,
        offset,
        bins,
        total,
        highPercentile,
        domainMin,
        domainSpan,
      );
    }

    if (max <= min + 1e-6) {
      max = min + Math.max(domainSpan * 1e-3, 1e-4);
    }

    bands.push({
      min,
      max,
      mean,
      stddev,
      isLog: isComplex || boundsMode === "sar_db",
    });
  }

  return bands;
}

/**
 * Build a 1024-entry RGBA Uint8Array CDF equalization LUT from a packed 4×bins
 * histogram. Channel values are normalized into 0..255 for LinearFilter lookup.
 */
export function buildCdfLutFromHistogram(
  hist: Uint32Array,
  bins: number,
  singleBand = false,
): Uint8Array {
  const lut = new Uint8Array(LUT_SIZE * 4);
  const channelCdf = (ch: number): Float32Array => {
    const offset = ch * bins;
    const cdf = new Float32Array(bins);
    let total = 0;
    for (let b = 0; b < bins; b++) {
      total += hist[offset + b];
      cdf[b] = total;
    }
    if (total <= 0) {
      for (let b = 0; b < bins; b++) cdf[b] = b / Math.max(1, bins - 1);
      return cdf;
    }
    // Skip leading zero-count offset so minimum occupied bin maps near 0
    let cdfMin = 0;
    for (let b = 0; b < bins; b++) {
      if (cdf[b] > 0) {
        cdfMin = cdf[b];
        break;
      }
    }
    const denom = Math.max(1, total - cdfMin);
    for (let b = 0; b < bins; b++) {
      cdf[b] = Math.max(0, Math.min(1, (cdf[b] - cdfMin) / denom));
    }
    return cdf;
  };

  const c0 = channelCdf(singleBand ? 0 : 0);
  const c1 = singleBand ? c0 : channelCdf(1);
  const c2 = singleBand ? c0 : channelCdf(2);

  const sample = (cdf: Float32Array, t: number): number => {
    const pos = Math.max(0, Math.min(bins - 1, t * (bins - 1)));
    const i0 = Math.floor(pos);
    const i1 = Math.min(bins - 1, i0 + 1);
    const frac = pos - i0;
    return cdf[i0] * (1 - frac) + cdf[i1] * frac;
  };

  for (let i = 0; i < LUT_SIZE; i++) {
    const t = i / (LUT_SIZE - 1);
    const o = i * 4;
    lut[o] = Math.round(sample(c0, t) * 255);
    lut[o + 1] = Math.round(sample(c1, t) * 255);
    lut[o + 2] = Math.round(sample(c2, t) * 255);
    lut[o + 3] = 255;
  }
  return lut;
}

/** Evaluate a row-based quadratic polynomial table matching the SLC shader. */
export function evalRadiometricPoly(
  poly: number[][] | undefined,
  row: number,
): number {
  if (!poly || poly.length === 0) return 0;
  let total = 0;
  for (let r = 0; r < Math.min(3, poly.length); r++) {
    const coef = poly[r];
    if (!coef) continue;
    total += (coef[0] ?? 0) + (coef[1] ?? 0) * row + (coef[2] ?? 0) * row * row;
  }
  return total;
}

/** Compute SAR/SLC power in dB with optional noise subtraction & sigma0 scaling. */
export function computeSarDb(
  re: number,
  im: number,
  row: number,
  radiometric?: RadiometricParams | null,
  useRadiometric = false,
): number {
  const mag2 = re * re + im * im;
  const noise = useRadiometric
    ? evalRadiometricPoly(radiometric?.noise?.poly, row)
    : 0;
  const sigma =
    useRadiometric && radiometric?.sigma0?.length
      ? Math.max(evalRadiometricPoly(radiometric.sigma0, row), 1e-10)
      : 1;
  const cal = Math.max(mag2 - noise, 1e-6) * sigma;
  return 10 * Math.log10(Math.max(cal, 1e-10));
}

/**
 * Compute stats directly from raw numeric pixel arrays (used for unbounded dB
 * values and arbitrary integer/float rasters in the Web Worker).
 */
export function computeStatsFromValues(
  values: ArrayLike<number>,
  options: {
    boundsMode: BoundsMode;
    lowPercentile?: number;
    highPercentile?: number;
    sigmaMultiplier?: number;
    skipZero?: boolean;
    isLog?: boolean;
  },
): BandStretch {
  const {
    boundsMode,
    lowPercentile = 2,
    highPercentile = 98,
    sigmaMultiplier = 2.5,
    skipZero = true,
    isLog = false,
  } = options;

  let lo = Infinity;
  let hi = -Infinity;
  let sum = 0;
  let sumSq = 0;
  let count = 0;

  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (skipZero && v === 0) continue;
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
    sum += v;
    sumSq += v * v;
    count++;
  }

  if (count === 0 || !Number.isFinite(lo)) {
    return { min: 0, max: 1, mean: 0.5, stddev: 0, isLog };
  }

  const mean = sum / count;
  const stddev = Math.sqrt(Math.max(0, sumSq / count - mean * mean));

  if (lo === hi) {
    return { min: lo, max: lo + 1, mean, stddev: 0, isLog };
  }

  if (boundsMode === "linear") {
    return { min: lo, max: hi, mean, stddev, isLog };
  }

  if (boundsMode === "sigma") {
    const k = Math.max(0.1, sigmaMultiplier);
    const min = Math.max(lo, mean - k * stddev);
    const max = Math.min(hi, mean + k * stddev);
    return {
      min,
      max: max > min ? max : min + Math.max(stddev * 0.1, 1e-4),
      mean,
      stddev,
      isLog,
    };
  }

  const bins = EBINS;
  const scale = bins / (hi - lo);
  const hist = new Uint32Array(bins);
  let total = 0;

  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (skipZero && v === 0) continue;
    if (!Number.isFinite(v)) continue;
    let b = Math.floor((v - lo) * scale);
    if (b >= bins) b = bins - 1;
    if (b < 0) b = 0;
    hist[b]++;
    total++;
  }

  const min = percentileFromHist(
    hist,
    0,
    bins,
    total,
    lowPercentile,
    lo,
    hi - lo,
  );
  const max = percentileFromHist(
    hist,
    0,
    bins,
    total,
    highPercentile,
    lo,
    hi - lo,
  );

  return {
    min,
    max: max > min ? max : min + 1e-4,
    mean,
    stddev,
    isLog,
  };
}
