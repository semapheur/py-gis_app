import { fromUrl, Pool } from "geotiff";
import type { RadiometricParams } from "#lib/utils/types.js";
import {
  EBINS,
  CHANNELS,
  buildCdfLutFromHistogram,
  computeSarDb,
  computeStatsFromValues,
  type BandStretch,
  type BoundsMode,
} from "#lib/contexts/ol_image_viewer/stretch_stats.js";

export type Extent = [number, number, number, number];
export type { BandStretch };

export interface PixelRegion {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface BandStretchRequest {
  requestId: string;
  url: string;
  extent: Extent | null;
  pixelRegion?: PixelRegion | null;
  sampleSize?: number;
  boundsMode?: BoundsMode;
  lowPercentile?: number;
  highPercentile?: number;
  sigmaMultiplier?: number;
  isComplex?: boolean;
  useRadiometric?: boolean;
  radiometricParams?: RadiometricParams | null;
}

export interface BandStretchResult {
  type: "result";
  requestId: string;
  bands: BandStretch[];
  singleBand: boolean;
  isComplex: boolean;
  histogram: Uint32Array;
  cdfLut: Uint8Array;
}

export interface BandStretchError {
  type: "error";
  requestId: string;
  message: string;
}

const pool = new Pool();
const LUMA: [number, number, number] = [0.2126, 0.7152, 0.0722];

function toTypedNumbers(raw: unknown): ArrayLike<number> {
  if (
    raw instanceof Float32Array ||
    raw instanceof Float64Array ||
    raw instanceof Uint16Array ||
    raw instanceof Int16Array ||
    raw instanceof Uint8Array ||
    raw instanceof Int32Array ||
    raw instanceof Uint32Array
  ) {
    return raw;
  }
  return new Float32Array(0);
}

function normalizeDisplayScale(
  values: ArrayLike<number>,
  bitsPerSample: number,
): number {
  if (values instanceof Uint8Array) return 255;
  if (values instanceof Uint16Array) {
    return bitsPerSample > 8 && bitsPerSample <= 16
      ? (1 << bitsPerSample) - 1
      : 65535;
  }
  if (values instanceof Int16Array) return 32767;
  return 1;
}

function buildNormalizedHistogram(
  channels: ArrayLike<number>[],
  scales: number[],
  singleBand: boolean,
): Uint32Array {
  const hist = new Uint32Array(EBINS * CHANNELS);
  const count = channels[0]?.length ?? 0;
  if (count === 0) return hist;

  const s0 = scales[0] || 1;
  const s1 = singleBand ? s0 : scales[1] || 1;
  const s2 = singleBand ? s0 : scales[2] || 1;
  const c0 = channels[0];
  const c1 = singleBand ? c0 : (channels[1] ?? c0);
  const c2 = singleBand ? c0 : (channels[2] ?? c0);

  const push = (ch: number, v: number) => {
    if (!Number.isFinite(v)) return;
    const clamped = v < 0 ? 0 : v > 1 ? 1 : v;
    const bin = Math.min(EBINS - 1, Math.floor(clamped * EBINS));
    hist[ch * EBINS + bin]++;
  };

  for (let i = 0; i < count; i++) {
    const r = c0[i] / s0;
    const g = c1[i] / s1;
    const b = c2[i] / s2;
    const luma = r * LUMA[0] + g * LUMA[1] + b * LUMA[2];
    push(0, r);
    push(1, g);
    push(2, b);
    push(3, luma);
  }

  return hist;
}

self.onmessage = async (event: MessageEvent<BandStretchRequest>) => {
  const {
    requestId,
    url,
    extent,
    pixelRegion = null,
    sampleSize = 256,
    boundsMode = "percentile",
    lowPercentile = 2,
    highPercentile = 98,
    sigmaMultiplier = 2.5,
    isComplex = false,
    useRadiometric = false,
    radiometricParams = null,
  } = event.data;

  try {
    const tiff = await fromUrl(url, { allowFullFile: false });
    const image = await tiff.getImage();

    const imageWidth = image.getWidth();
    const imageHeight = image.getHeight();
    const rawSamples = image.getSamplesPerPixel();
    const rawBits = image.getBitsPerSample() as unknown;
    const bitsPerSample = Array.isArray(rawBits)
      ? Number(rawBits[0]) || 8
      : Number(rawBits) || 8;
    const detectedComplex =
      isComplex || (rawSamples === 2 && bitsPerSample >= 16);
    const singleBand = detectedComplex ? true : rawSamples === 1;

    let window: Extent | undefined;
    if (pixelRegion) {
      const col0 = Math.max(
        0,
        Math.min(imageWidth - 1, Math.floor(pixelRegion.x0)),
      );
      const row0 = Math.max(
        0,
        Math.min(imageHeight - 1, Math.floor(pixelRegion.y0)),
      );
      const col1 = Math.max(
        col0 + 1,
        Math.min(imageWidth, Math.ceil(pixelRegion.x1)),
      );
      const row1 = Math.max(
        row0 + 1,
        Math.min(imageHeight, Math.ceil(pixelRegion.y1)),
      );
      window = [col0, row0, col1, row1];
    } else if (extent) {
      const origin = image.getOrigin();
      const resolution = image.getResolution();
      const xRes = Math.abs(resolution[0]) || 1;
      const yRes = Math.abs(resolution[1]) || 1;
      const imgLeft = origin[0];
      const imgTop = origin[1];

      const [minX, minY, maxX, maxY] = extent;
      const col0 = Math.max(0, Math.floor((minX - imgLeft) / xRes));
      const col1 = Math.min(imageWidth, Math.ceil((maxX - imgLeft) / xRes));
      const row0 = Math.max(0, Math.floor((imgTop - maxY) / yRes));
      const row1 = Math.min(imageHeight, Math.ceil((imgTop - minY) / yRes));

      if (col1 > col0 && row1 > row0) {
        window = [col0, row0, col1, row1];
      }
    }

    const windowWidth = window ? window[2] - window[0] : imageWidth;
    const windowHeight = window ? window[3] - window[1] : imageHeight;
    const outWidth = Math.max(1, Math.min(windowWidth, sampleSize));
    const outHeight = Math.max(1, Math.min(windowHeight, sampleSize));
    const rowStart = window ? window[1] : 0;
    const rowScale = windowHeight / outHeight;

    const samplesToRead = detectedComplex
      ? [0, 1]
      : Array.from({ length: Math.min(rawSamples, 3) }, (_, i) => i);

    const rasters = await image.readRasters({
      window,
      samples: samplesToRead,
      pool,
      width: outWidth,
      height: outHeight,
    });

    let bands: BandStretch[];
    let histogram: Uint32Array;

    if (detectedComplex) {
      const realArr = toTypedNumbers(rasters[0]);
      const imagArr = toTypedNumbers(rasters[1] ?? rasters[0]);
      const n = Math.min(realArr.length, imagArr.length);
      const dbValues = new Float32Array(n);
      const normValues = new Float32Array(n);

      for (let i = 0; i < n; i++) {
        const y = rowStart + Math.floor(i / outWidth) * rowScale;
        const db = computeSarDb(
          realArr[i],
          imagArr[i],
          y,
          radiometricParams,
          useRadiometric,
        );
        dbValues[i] = db;
        normValues[i] = Math.max(0, Math.min(1, (db + 45) / 60));
      }

      const dbStats = computeStatsFromValues(dbValues, {
        boundsMode: boundsMode === "sar_db" ? "percentile" : boundsMode,
        lowPercentile,
        highPercentile,
        sigmaMultiplier,
        skipZero: false,
        isLog: true,
      });

      bands = [dbStats];
      histogram = buildNormalizedHistogram([normValues], [1], true);
    } else {
      const arrays = samplesToRead.map((_, idx) =>
        toTypedNumbers(rasters[idx]),
      );
      const scales = arrays.map((arr) =>
        normalizeDisplayScale(arr, bitsPerSample),
      );

      bands = arrays.map((arr, idx) => {
        const stats = computeStatsFromValues(arr, {
          boundsMode,
          lowPercentile,
          highPercentile,
          sigmaMultiplier,
          skipZero: true,
          isLog: false,
        });
        const scale = scales[idx] || 1;
        return {
          min: Math.max(0, Math.min(1, stats.min / scale)),
          max: Math.max(0, Math.min(1, stats.max / scale)),
          mean: Math.max(0, Math.min(1, stats.mean / scale)),
          stddev: stats.stddev / scale,
          isLog: false,
        };
      });

      histogram = buildNormalizedHistogram(arrays, scales, singleBand);
    }

    const cdfLut = buildCdfLutFromHistogram(histogram, EBINS, singleBand);

    const result: BandStretchResult = {
      type: "result",
      requestId,
      bands,
      singleBand,
      isComplex: detectedComplex,
      histogram,
      cdfLut,
    };

    self.postMessage(result, [
      histogram.buffer,
      cdfLut.buffer,
    ] as unknown as WindowPostMessageOptions);
  } catch (e) {
    const error: BandStretchError = {
      type: "error",
      requestId,
      message: e instanceof Error ? e.message : String(e),
    };
    self.postMessage(error);
  }
};
