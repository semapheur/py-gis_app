import { fromUrl, Pool, type GeoTIFF, type GeoTIFFImage } from "geotiff";

type PixelValues =
  | Int8Array
  | Uint8Array
  | Uint8ClampedArray
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | Float32Array
  | Float64Array;

export type Extent = [number, number, number, number];

export interface BandStretchRequest {
  requestId: string;
  url: string;
  extent: Extent | null;
  sampleSize?: number;
  lowPercentile?: number;
  highPercentile?: number;
  isComplex?: boolean;
  skipZero?: boolean;
}

export interface BandStretch {
  min: number;
  max: number;
  isLog: boolean;
}

export interface BandStretchResult {
  type: "result";
  requestId: string;
  bands: BandStretch[];
  singleBand: boolean;
  isComplex: boolean;
  outOfBounds?: boolean;
}

export interface BandStretchError {
  type: "error";
  requestId: string;
  message: string;
}

interface CachedTiff {
  tiff: GeoTIFF;
  image: GeoTIFFImage;
  noData: number | null;
  isComplexSampleFormat: boolean;
}

const pool = new Pool();
const tiffCache = new Map<string, Promise<CachedTiff>>();

function getOrOpenTiff(url: string): Promise<CachedTiff> {
  const existing = tiffCache.get(url);
  if (existing) return existing;

  const promise = (async () => {
    const tiff = await fromUrl(url, { allowFullFile: false });
    const image = await tiff.getImage();
    const rawNoData = image.getGDALNoData();
    const noData =
      rawNoData !== null && Number.isFinite(rawNoData) ? rawNoData : null;

    // TIFF SampleFormat tag: 5 = ComplexInt, 6 = ComplexIEEEFP
    const sampleFormats = image.getFileDirectory().SampleFormat as
      number[] | undefined;
    const isComplexSampleFormat = Array.isArray(sampleFormats)
      ? sampleFormats.some((f) => f === 5 || f === 6)
      : false;

    return { tiff, image, noData, isComplexSampleFormat };
  })();

  promise.catch(() => {
    // Evict failed promises so subsequent pan/zoom retries cleanly
    tiffCache.delete(url);
  });

  tiffCache.set(url, promise);
  return promise;
}

function computePercentile(
  values: PixelValues,
  percentile: number,
  options: { skipZero: boolean; noData: number | null },
): number {
  const { skipZero, noData } = options;
  const clampedPct = Math.max(0, Math.min(100, percentile));

  let lo = Infinity;
  let hi = -Infinity;

  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (skipZero && v === 0) continue;
    if (noData !== null && v === noData) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }

  if (!Number.isFinite(lo)) return 0;
  if (lo === hi) return lo;

  const bins = 1024;
  const range = hi - lo;
  const scale = bins / range;
  const hist = new Uint32Array(bins);

  let total = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (skipZero && v === 0) continue;
    if (noData !== null && v === noData) continue;

    let bin = Math.floor((v - lo) * scale);
    if (bin >= bins) bin = bins - 1;
    if (bin < 0) bin = 0;

    hist[bin]++;
    total++;
  }

  if (total === 0) return 0;

  const target = (clampedPct / 100) * total;
  let cumulative = 0;
  for (let b = 0; b < bins; b++) {
    const count = hist[b];
    if (cumulative + count >= target && count > 0) {
      // Linearly interpolate within the matching bin for accurate cuts
      const fraction = (target - cumulative) / count;
      return lo + (b + fraction) / scale;
    }
    cumulative += count;
  }
  return hi;
}

/**
 * Computes 10 * log10(re^2 + im^2) safely across ANY numeric TypedArray
 * (Int16Array, Float32Array, etc.) without corrupting byte offsets.
 */
function computeDbMagnitude(
  real: PixelValues,
  imag: PixelValues,
  noData: number | null,
): Float32Array {
  const n = Math.min(real.length, imag.length);
  const db = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const re = real[i];
    const im = imag[i];
    if (
      !Number.isFinite(re) ||
      !Number.isFinite(im) ||
      (noData !== null && (re === noData || im === noData))
    ) {
      db[i] = NaN;
      continue;
    }
    const mag2 = re * re + im * im;
    db[i] = mag2 > 0 ? 10 * Math.log10(mag2) : NaN;
  }
  return db;
}

function deinterleaveComplex(
  interleaved: PixelValues,
): [Float32Array, Float32Array] {
  const n = Math.floor(interleaved.length / 2);
  const real = new Float32Array(n);
  const imag = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    real[i] = interleaved[i * 2];
    imag[i] = interleaved[i * 2 + 1];
  }
  return [real, imag];
}

function computePixelWindow(
  image: GeoTIFFImage,
  extent: Extent,
): Extent | null {
  const imageWidth = image.getWidth();
  const imageHeight = image.getHeight();
  const [imgMinX, imgMinY, imgMaxX, imgMaxY] = image.getBoundingBox();

  const imgSpanX = imgMaxX - imgMinX;
  const imgSpanY = imgMaxY - imgMinY;
  if (imgSpanX <= 0 || imgSpanY <= 0) return null;

  const [minX, minY, maxX, maxY] = extent;

  const col0 = Math.max(
    0,
    Math.floor(((minX - imgMinX) / imgSpanX) * imageWidth),
  );
  const col1 = Math.min(
    imageWidth,
    Math.ceil(((maxX - imgMinX) / imgSpanX) * imageWidth),
  );

  // Image rows count top-down from imgMaxY -> imgMinY
  const row0 = Math.max(
    0,
    Math.floor(((imgMaxY - maxY) / imgSpanY) * imageHeight),
  );
  const row1 = Math.min(
    imageHeight,
    Math.ceil(((imgMaxY - minY) / imgSpanY) * imageHeight),
  );

  if (col1 <= col0 || row1 <= row0) return null;
  return [col0, row0, col1, row1];
}

self.onmessage = async (event: MessageEvent<BandStretchRequest>) => {
  const {
    requestId,
    url,
    extent,
    sampleSize = 256,
    lowPercentile = 2,
    highPercentile = 98,
    isComplex: requestedComplex = false,
    skipZero,
  } = event.data;

  try {
    const { image, noData, isComplexSampleFormat } = await getOrOpenTiff(url);
    const imageWidth = image.getWidth();
    const imageHeight = image.getHeight();
    const rawSamples = image.getSamplesPerPixel();
    const isComplex = requestedComplex || isComplexSampleFormat;
    const singleBand = isComplex ? true : rawSamples === 1;

    let window: Extent | undefined;
    if (extent) {
      const clipped = computePixelWindow(image, extent);
      if (!clipped) {
        const emptyResult: BandStretchResult = {
          type: "result",
          requestId,
          bands: [],
          singleBand,
          isComplex,
          outOfBounds: true,
        };
        self.postMessage(emptyResult);
        return;
      }
      window = clipped;
    }

    const windowWidth = window ? window[2] - window[0] : imageWidth;
    const windowHeight = window ? window[3] - window[1] : imageHeight;
    const outWidth = Math.max(1, Math.min(windowWidth, sampleSize));
    const outHeight = Math.max(1, Math.min(windowHeight, sampleSize));

    const samplesToRead =
      isComplex && rawSamples >= 2
        ? [0, 1]
        : isComplex
          ? [0]
          : Array.from({ length: Math.min(rawSamples, 3) }, (_, i) => i);

    const rasters = await image.readRasters({
      window,
      samples: samplesToRead,
      pool,
      width: outWidth,
      height: outHeight,
      resampleMethod: "nearest",
    });

    let bands: BandStretch[];

    if (isComplex) {
      let real: PixelValues;
      let imag: PixelValues;

      if (rawSamples >= 2) {
        real = rasters[0] as PixelValues;
        imag = rasters[1] as PixelValues;
      } else {
        [real, imag] = deinterleaveComplex(rasters[0] as PixelValues);
      }

      const db = computeDbMagnitude(real, imag, noData);
      // Never skip 0 dB (|z| = 1 is a valid pixel value!).
      const effectiveSkipZero = skipZero ?? false;

      bands = [
        {
          min: computePercentile(db, lowPercentile, {
            skipZero: effectiveSkipZero,
            noData: null,
          }),
          max: computePercentile(db, highPercentile, {
            skipZero: effectiveSkipZero,
            noData: null,
          }),
          isLog: true,
        },
      ];
    } else {
      const effectiveSkipZero = skipZero ?? noData === null;
      bands = samplesToRead.map((_, idx) => {
        const data = rasters[idx] as PixelValues;
        return {
          min: computePercentile(data, lowPercentile, {
            skipZero: effectiveSkipZero,
            noData,
          }),
          max: computePercentile(data, highPercentile, {
            skipZero: effectiveSkipZero,
            noData,
          }),
          isLog: false,
        };
      });
    }

    const result: BandStretchResult = {
      type: "result",
      requestId,
      bands,
      singleBand,
      isComplex,
    };
    self.postMessage(result);
  } catch (e) {
    const error: BandStretchError = {
      type: "error",
      requestId,
      message: e instanceof Error ? e.message : String(e),
    };
    self.postMessage(error);
  }
};
