import { fromUrl, Pool } from "geotiff";
import type Map from "ol/Map";
import type { Extent } from "ol/extent";
import { unByKey } from "ol/Observable";
import type { EventsKey } from "ol/events";
import type {
  BandStretchRequest,
  BandStretchResult,
  BandStretchError,
  PixelRegion,
} from "#lib/workers/bandstretch.worker.js";
import type {
  BandStatistics,
  ImageInfo,
  RadiometricParams,
} from "#lib/utils/types.js";
import { DEFAULT_INTERPOLATION, type Interpolation } from "./interpolation.js";
import { DEFAULT_RAMP_ID, buildLut, getRampDef } from "./ramp.js";
import {
  MAX_FILTERS,
  buildConvSnapshot,
  createConvStepFromPreset,
  createCustomConvStep,
  type ConvSpace,
  type ConvStep,
  type KernelSize,
} from "./convolution.js";
import {
  type CoordinateSpaceMode,
  type RpcCoordinateClient,
  type RpcProjectedCoord,
  detectHasRpc,
} from "./coord_space.js";
import {
  BINS,
  CHANNELS,
  EBINS,
  buildCdfLutFromHistogram,
  computeStatsFromHistogram,
  type BandStretch,
  type BoundsMode,
} from "./stretch_stats.js";
import {
  TslPipeline,
  isSoftwareGl,
  type DeepImage,
  type GpuBackend,
  type PipelineParams,
  type RGB,
} from "./tsl_pipeline.js";
import {
  olCoordToTexel,
  olExtentToPixelRegion,
  type TslRasterLayer,
} from "./tsl_raster_layer.js";
import type { Enhancement } from "./styling.js";

export type { BoundsMode, BandStretch };

export interface PickedPixelReadout {
  imageX: number;
  imageY: number;
  adjusted: RGB;
  original: RGB;
  projected?: RpcProjectedCoord | null;
}

export interface BandStretchManagerOptions {
  imageInfo: ImageInfo;
  imageExtent: Extent;
  coordMode: CoordinateSpaceMode;
  hasRpc: boolean;
  radiometricParams?: RadiometricParams | null;
  rpcClient?: RpcCoordinateClient;
  debounceMs?: number;
  lowPercentile?: number;
  highPercentile?: number;
  sampleSize?: number;
}

function isComplexBand(band: BandStatistics): boolean {
  return band.data_type.toLowerCase().startsWith("c");
}

function stretchRange(band: BandStatistics) {
  if (isComplexBand(band)) {
    const amplitudeScale = band.stddev * Math.SQRT2;
    return { min: 0, max: Math.max(amplitudeScale * 4, 1e-6) };
  }
  return { min: band.min, max: band.max };
}

/**
 * Fixed OpenLayers style-expression builder retained for backwards compatibility
 * with any non-TSL consumers. Fixes the previous undefined maxDb, invalid log(),
 * single-band, and missing enhancement uniform bugs.
 */
export function buildStyleExpression(
  bands: BandStatistics[],
): Record<string, unknown> {
  const safeBands = bands.length
    ? bands
    : [
        {
          data_type: "uint8",
          color_interpretation: "gray",
          min: 0,
          max: 255,
          mean: 127,
          stddev: 64,
        },
      ];
  const singleBand = safeBands.length === 1;
  const isComplex = isComplexBand(safeBands[0]);

  const linearStretch = (bandIndex: number) => {
    const b = safeBands[Math.min(bandIndex - 1, safeBands.length - 1)];
    const { min, max } = stretchRange(b);
    const range = max - min || 1;
    return ["clamp", ["/", ["-", ["band", bandIndex], min], range], 0, 1];
  };

  const logStretch = () => {
    const b = safeBands[0];
    const minDb = Number.isFinite(b.min) && b.min > -120 ? b.min : -30;
    const maxDb = Number.isFinite(b.max) && b.max > minDb ? b.max : minDb + 30;
    const rangeDb = maxDb - minDb || 1;
    const re: unknown[] = ["band", 1];
    const im: unknown[] = ["band", 2];
    const mag2: unknown[] = ["+", ["*", re, re], ["*", im, im]];
    const log10Expr: unknown[] = [
      "/",
      ["log", ["max", mag2, 1e-10]],
      Math.LN10,
    ];
    const powerDb: unknown[] = ["*", 10, log10Expr];
    return ["clamp", ["/", ["-", powerDb, minDb], rangeDb], 0, 1];
  };

  const raw = isComplex
    ? (() => {
        const s = logStretch();
        return { r: s, g: s, b: s };
      })()
    : singleBand
      ? { r: linearStretch(1), g: linearStretch(1), b: linearStretch(1) }
      : { r: linearStretch(1), g: linearStretch(2), b: linearStretch(3) };

  const gamma = (channel: unknown) => [
    "^",
    ["clamp", ["*", channel, ["^", 2, ["var", "exposure"]]], 0, 1],
    ["/", 1, ["max", ["var", "gamma"], 0.01]],
  ];

  const gammaExposed = {
    r: gamma(raw.r),
    g: gamma(raw.g),
    b: gamma(raw.b),
  };

  const saturated =
    singleBand || isComplex
      ? gammaExposed
      : (() => {
          const luma = [
            "+",
            ["*", 0.2126, gammaExposed.r],
            ["*", 0.7152, gammaExposed.g],
            ["*", 0.0722, gammaExposed.b],
          ];
          const sat = (channel: unknown) => [
            "clamp",
            ["+", luma, ["*", ["var", "saturation"], ["-", channel, luma]]],
            0,
            1,
          ];
          return {
            r: sat(gammaExposed.r),
            g: sat(gammaExposed.g),
            b: sat(gammaExposed.b),
          };
        })();

  const enhance = (channel: unknown) => [
    "clamp",
    [
      "+",
      ["var", "brightness"],
      ["*", ["var", "contrast"], ["-", channel, 0.5]],
      0.5,
    ],
    0,
    1,
  ];

  return {
    color: [
      "array",
      enhance(saturated.r),
      enhance(saturated.g),
      enhance(saturated.b),
      1,
    ],
  };
}

function normalizeTypedArrayValue(
  arr: ArrayLike<number>,
  bitsPerSample: number,
): number {
  if (arr instanceof Uint8Array) return 255;
  if (arr instanceof Uint16Array) {
    return bitsPerSample > 8 && bitsPerSample <= 16
      ? (1 << bitsPerSample) - 1
      : 65535;
  }
  if (arr instanceof Int16Array) return 32767;
  return 1;
}

interface PyramidLevel {
  image: Awaited<ReturnType<Awaited<ReturnType<typeof fromUrl>>["getImage"]>>;
  width: number;
  height: number;
}

interface PixelWindow {
  col0: number;
  row0: number;
  col1: number;
  row1: number;
}

interface CachedOverview {
  image: DeepImage;
  window: PixelWindow;
  texSize: [number, number];
}

/**
 * Svelte 5 reactive Band Stretch & Enhancement Manager driving the Three.js
 * WebGPU / TSL multi-pass raster pipeline with automatic WebGL2 + Web Worker
 * fallback.
 */
export class BandStretchManager {
  // Backend & status state
  activeBackend = $state<GpuBackend | "pending">("pending");
  isDeepPath = $state(false);
  hasFloat32 = $state(false);
  coordMode = $state<CoordinateSpaceMode>("projected");
  hasRpc = $state(false);
  isComputing = $state(false);
  isLoadingImage = $state(false);
  error = $state<string | null>(null);
  singleBand = $state(false);
  isComplex = $state(false);

  // Stretch & curve parameters
  boundsMode = $state<BoundsMode>("percentile");
  curveMode = $state<0 | 1 | 2 | 3 | 4>(0);
  lowPercentile = $state(2);
  highPercentile = $state(98);
  sigmaMultiplier = $state(2.5);
  midtone = $state(0.5);
  curveStrength = $state(5);
  locked = $state(false);
  autoVisible = $state(true);
  radiometricEnabled = $state(false);

  // Display band mapping (0-based GeoTIFF sample indices for R, G, B)
  bandMapping = $state<[number, number, number]>([0, 1, 2]);
  bandCount = $state(1);
  bandLabels = $state<string[]>(["Band 1"]);

  // Spatial filter & convolution chain
  denoise = $state(0);
  sharpen = $state(0);
  convSpace = $state<ConvSpace>("srgb");
  convSteps = $state<ConvStep[]>([]);
  interpolation = $state<Interpolation>(DEFAULT_INTERPOLATION);

  // Output tone & histogram window controls
  sigmoidAmount = $state(0);
  sigmoidMid = $state(0.5);
  bitDepth = $state(16);
  dither = $state(0);
  histLo = $state(0);
  histHi = $state(1);
  invert = $state(false);
  rampId = $state(DEFAULT_RAMP_ID);

  // Per-band manual bounds (normalized 0..1 for EO, dB for SAR log mode)
  manualBounds = $state<{ min: number; max: number }[]>([
    { min: 0, max: 1 },
    { min: 0, max: 1 },
    { min: 0, max: 1 },
  ]);

  // Readouts & histograms
  lastStretch = $state<BandStretchResult | null>(null);
  imageExtentStats = $state<{
    black: [number, number, number];
    white: [number, number, number];
  } | null>(null);
  regionExtentStats = $state<{
    black: [number, number, number];
    white: [number, number, number];
  } | null>(null);
  displayHistogram = $state<Uint32Array>(new Uint32Array(BINS * CHANNELS));
  extentHistogram = $state<Uint32Array | null>(null);
  pickedPixel = $state<PickedPixelReadout | null>(null);

  readonly #pipeline: TslPipeline;
  readonly #layer: TslRasterLayer;
  readonly #map: Map;
  readonly #url: string;
  readonly #imageInfo: ImageInfo;
  readonly #rpcClient?: RpcCoordinateClient;
  readonly #radiometricParams?: RadiometricParams | null;
  readonly #debounceMs: number;
  readonly #sampleSize: number;

  #worker: Worker | null = null;
  #pendingRequestId: string | null = null;
  #debounceTimer: ReturnType<typeof setTimeout> | null = null;
  #moveendKey: EventsKey | null = null;
  #canvas: HTMLCanvasElement | null = null;
  #loadedImage: DeepImage | null = null;
  #tiff: Awaited<ReturnType<typeof fromUrl>> | null = null;
  #pyramidLevels: PyramidLevel[] = [];
  #loadedWindow: PixelWindow | null = null;
  #loadedTexSize: [number, number] = [0, 0];
  #overviewCache: CachedOverview | null = null;
  #rgbaScratch: Float32Array | null = null;
  #tileAbort: AbortController | null = null;
  #rawSamples = 1;
  #bitsPerSample = 8;
  #tileRequestId = 0;
  #tileDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  #renderInFlight = false;
  #renderQueued: "all" | "conv" | "tonal" | "display" | null = null;
  #fullWidth = 0;
  #fullHeight = 0;
  #imageExtent: Extent;
  #enhancement: Enhancement = {
    brightness: 0,
    contrast: 1,
    exposure: 0,
    saturation: 1,
    gamma: 1,
  };
  #lastCdfLut: Uint8Array | null = null;
  #started = false;
  #stopped = false;
  #geotiffPool = new Pool();

  constructor(
    pipeline: TslPipeline,
    layer: TslRasterLayer,
    map: Map,
    url: string,
    options: BandStretchManagerOptions,
  ) {
    this.#pipeline = pipeline;
    this.#layer = layer;
    this.#map = map;
    this.#url = url;
    this.#imageInfo = options.imageInfo;
    this.#imageExtent = options.imageExtent;
    this.coordMode = options.coordMode;
    this.hasRpc = options.hasRpc;
    this.#rpcClient = options.rpcClient;
    this.#radiometricParams = options.radiometricParams ?? null;
    this.#debounceMs = options.debounceMs ?? (isSoftwareGl ? 600 : 350);
    this.lowPercentile = options.lowPercentile ?? 2;
    this.highPercentile = options.highPercentile ?? 98;
    this.#sampleSize = options.sampleSize ?? 256;

    const bands = options.imageInfo.band_statistics ?? [];
    this.isComplex =
      options.imageInfo.image_type === "slc" ||
      (bands.length > 0 && isComplexBand(bands[0]));
    const count = Math.max(1, bands.length);
    this.#initBandMetadata(count, bands);
    this.singleBand = this.isMonoDisplay;
    if (this.isComplex) {
      this.boundsMode = "sar_db";
      this.radiometricEnabled = Boolean(options.radiometricParams);
      this.manualBounds = [
        { min: -30, max: 0 },
        { min: -30, max: 0 },
        { min: -30, max: 0 },
      ];
    }
  }

  #initBandMetadata(count: number, stats: readonly BandStatistics[]) {
    const safeCount = Math.max(1, count);
    this.bandCount = safeCount;
    this.bandLabels = Array.from({ length: safeCount }, (_, i) => {
      const interp = stats[i]?.color_interpretation?.trim();
      if (interp && interp.toLowerCase() !== "undefined") {
        const pretty = interp.charAt(0).toUpperCase() + interp.slice(1);
        return `Band ${i + 1} · ${pretty}`;
      }
      return `Band ${i + 1}`;
    });
    if (this.isComplex || safeCount === 1) {
      this.bandMapping = [0, 0, 0];
    } else if (safeCount === 2) {
      this.bandMapping = [0, 1, 0];
    } else {
      this.bandMapping = [0, 1, 2];
    }
  }

  /** True when the displayed image is single-band, complex SAR, or R=G=B show the same band. */
  get isMonoDisplay(): boolean {
    if (this.isComplex || this.bandCount <= 1) return true;
    const [r, g, b] = this.bandMapping;
    return r === g && g === b;
  }

  get pipeline(): TslPipeline {
    return this.#pipeline;
  }

  get imageSize(): [number, number] {
    return this.#pipeline.imageSize;
  }

  get fullImageSize(): [number, number] {
    return [this.#fullWidth, this.#fullHeight];
  }

  attachCanvas(canvas: HTMLCanvasElement) {
    this.#canvas = canvas;
    if (this.#started && !this.#pipeline.isInitialized) {
      void this.#initPipeline(canvas);
    }
  }

  start() {
    if (this.#started) return;
    this.#started = true;
    this.#stopped = false;

    this.#worker = new Worker(
      new URL("../../workers/bandstretch.worker.ts", import.meta.url),
      { type: "module" },
    );
    this.#worker.onmessage = (e) => this.#handleWorkerMessage(e);
    this.#worker.onerror = (e) => {
      this.error = e.message || "Band stretch worker error";
      this.isComputing = false;
    };

    this.#moveendKey = this.#map.on("moveend", () => {
      this.#scheduleTileUpdate();
      if (!this.locked) this.#scheduleRecompute();
    });

    const canvas = this.#canvas ?? this.#layer.canvas;
    if (canvas) {
      void this.#initPipeline(canvas);
    }
  }

  stop() {
    this.#stopped = true;
    this.#started = false;
    this.#tileRequestId++;
    this.#tileAbort?.abort();
    this.#tileAbort = null;
    if (this.#debounceTimer) {
      clearTimeout(this.#debounceTimer);
      this.#debounceTimer = null;
    }
    if (this.#tileDebounceTimer) {
      clearTimeout(this.#tileDebounceTimer);
      this.#tileDebounceTimer = null;
    }
    if (this.#moveendKey) {
      unByKey(this.#moveendKey);
      this.#moveendKey = null;
    }
    this.#worker?.terminate();
    this.#worker = null;
    this.#tiff = null;
    this.#pyramidLevels = [];
    this.#overviewCache = null;
    this.#rgbaScratch = null;
    this.#loadedImage = null;
    this.#loadedWindow = null;
    this.isComputing = false;
    this.isLoadingImage = false;
  }

  syncEnhancement(enh: Enhancement) {
    this.#enhancement = { ...enh };
    if (this.#pipeline.isInitialized) {
      this.applyParams("tonal");
    }
  }

  async handleDeviceLost(backend: GpuBackend, reason: string) {
    if (this.#stopped || !this.#canvas) return;
    this.error = `${backend.toUpperCase()} context lost (${reason}). Reinitializing...`;
    try {
      await this.#initPipeline(this.#canvas);
      this.error = null;
    } catch (e) {
      this.error =
        e instanceof Error ? e.message : "Failed to reinitialize GPU renderer";
    }
  }

  async #initPipeline(canvas: HTMLCanvasElement) {
    if (this.#stopped) return;
    try {
      if (!this.#pipeline.isInitialized) {
        await this.#pipeline.init(canvas);
      }
      this.activeBackend = this.#pipeline.backend;
      this.hasFloat32 = this.#pipeline.hasFloat32;

      const size = this.#map.getSize();
      if (size && size[0] > 0 && size[1] > 0) {
        this.#pipeline.resize(size[0], size[1]);
      }

      if (this.#radiometricParams) {
        this.#pipeline.setRadiometricParams(this.#radiometricParams);
      }

      if (!this.#loadedImage) {
        await this.#loadGeoTiffIntoPipeline();
      } else {
        this.#pipeline.setImage(this.#loadedImage);
        if (this.#loadedWindow) {
          this.#pipeline.setRowMapping(
            this.#loadedWindow.row0,
            this.#loadedWindow.row1 - this.#loadedWindow.row0,
          );
        }
        this.#pipeline.setInterpolation(this.interpolation);
        this.#pipeline.setConvolution(
          buildConvSnapshot(this.convSteps, this.convSpace),
        );
        if (this.#lastCdfLut) {
          this.#pipeline.setCdfLut(this.#lastCdfLut);
        }
        this.#pipeline.setRampLut(buildLut(getRampDef(this.rampId)));
        this.applyParams("all");
      }
    } catch (e) {
      this.error =
        e instanceof Error
          ? e.message
          : "Unable to initialize WebGPU/WebGL2 raster pipeline";
    }
  }

  async #loadGeoTiffIntoPipeline() {
    if (this.#stopped) return;
    this.isLoadingImage = true;
    this.error = null;

    try {
      // Larger BlockedSource cache (128 KB blocks × 512 = 64 MB) and decoded tile cache
      // dramatically cut HTTP Range requests and decompression overhead on pan/zoom.
      const tiff = await fromUrl(this.#url, {
        allowFullFile: false,
        blockSize: 131072,
        cacheSize: 512,
      } as Parameters<typeof fromUrl>[1]);
      (tiff as unknown as { cache: boolean }).cache = true;
      const imageCount = await tiff.getImageCount();
      const levels: PyramidLevel[] = [];
      for (let i = 0; i < imageCount; i++) {
        const img = await tiff.getImage(i);
        levels.push({
          image: img,
          width: img.getWidth(),
          height: img.getHeight(),
        });
      }
      // Sort pyramid levels largest → smallest (index 0 = full native resolution)
      levels.sort((a, b) => b.width * b.height - a.width * a.height);

      const base = levels[0];
      if (!base) throw new Error("GeoTIFF contains no image IFDs");

      this.#tiff = tiff;
      this.#pyramidLevels = levels;
      this.#fullWidth = base.width;
      this.#fullHeight = base.height;

      // Detect RPC metadata from base TIFF tags if not already flagged
      const fd = base.image.getFileDirectory() as unknown as
        Record<string, unknown> | undefined;
      if (detectHasRpc(this.#imageInfo.has_rpc, fd)) {
        this.hasRpc = true;
        this.coordMode = "rpc_pixel";
      }

      const rawSamples = base.image.getSamplesPerPixel();
      const rawBits = base.image.getBitsPerSample() as unknown;
      const bitsPerSample = Array.isArray(rawBits)
        ? Number(rawBits[0]) || 8
        : Number(rawBits) || 8;
      this.#rawSamples = rawSamples;
      this.#bitsPerSample = bitsPerSample;

      const isComplex =
        this.isComplex || (rawSamples === 2 && bitsPerSample >= 16);
      this.isComplex = isComplex;
      this.#initBandMetadata(rawSamples, this.#imageInfo.band_statistics ?? []);
      this.singleBand = this.isMonoDisplay;

      // Load initial full-image overview immediately so zooming out always works,
      // then trigger a viewport-resolution fetch if the user starts zoomed in.
      const fullWin: PixelWindow = {
        col0: 0,
        row0: 0,
        col1: this.#fullWidth,
        row1: this.#fullHeight,
      };
      const loaded = await this.#fetchWindowIntoPipeline(
        fullWin,
        ++this.#tileRequestId,
        { isOverview: true },
      );
      if (this.#stopped || !loaded) return;

      this.isLoadingImage = false;
      this.#scheduleRecompute(0);
      this.#scheduleTileUpdate(60);
    } catch (e) {
      this.isLoadingImage = false;
      this.error =
        e instanceof Error
          ? `GeoTIFF unavailable: ${e.message}`
          : "GeoTIFF imagery unavailable";
    }
  }

  #windowToExtent(win: PixelWindow): Extent {
    const [minX, minY, maxX, maxY] = this.#imageExtent;
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    const fw = Math.max(this.#fullWidth, 1);
    const fh = Math.max(this.#fullHeight, 1);
    return [
      minX + (win.col0 / fw) * spanX,
      maxY - (win.row1 / fh) * spanY,
      minX + (win.col1 / fw) * spanX,
      maxY - (win.row0 / fh) * spanY,
    ];
  }

  #scheduleTileUpdate(delay = 80) {
    if (this.#tileDebounceTimer) clearTimeout(this.#tileDebounceTimer);
    this.#tileDebounceTimer = setTimeout(() => {
      void this.#maybeFetchViewportTiles();
    }, delay);
  }

  #isAbortError(e: unknown, signal?: AbortSignal): boolean {
    if (signal?.aborted) return true;
    return e instanceof DOMException
      ? e.name === "AbortError"
      : e instanceof Error && /abort/i.test(e.name + " " + e.message);
  }

  /**
   * Computes output texture dimensions scaled to viewport CSS × DPR × overscan,
   * bucketed to multiples of 64 (and snapped to the active texture size when close)
   * so panning at a fixed zoom hits the zero-recompile GPU upload fast-path.
   */
  #computeTargetSize(win: PixelWindow, desiredScale: number): [number, number] {
    const winW = Math.max(1, win.col1 - win.col0);
    const winH = Math.max(1, win.row1 - win.row0);
    const maxDim = isSoftwareGl ? 1024 : 2048;
    const targetScale = Math.min(
      1,
      desiredScale,
      maxDim / Math.max(winW, winH, 1),
    );
    let outW = Math.max(1, Math.min(winW, Math.round(winW * targetScale)));
    let outH = Math.max(1, Math.min(winH, Math.round(winH * targetScale)));

    // Bucket up to multiples of 64 to maximize GPU texture reuse across pans
    const snap = (v: number, cap: number) =>
      Math.max(1, Math.min(cap, Math.ceil(v / 64) * 64));
    outW = snap(outW, Math.min(winW, maxDim));
    outH = snap(outH, Math.min(winH, maxDim));

    const [curW, curH] = this.#loadedTexSize;
    if (
      curW > 0 &&
      curH > 0 &&
      curW <= maxDim &&
      curH <= maxDim &&
      Math.abs(outW - curW) <= curW * 0.22 &&
      Math.abs(outH - curH) <= curH * 0.22
    ) {
      return [curW, curH];
    }
    return [outW, outH];
  }

  /**
   * Checks whether the current viewport extends outside the loaded GPU window,
   * approaches its margin, or demands finer resolution than the loaded window.
   * Restores the cached full-image overview instantly when zooming back out.
   */
  async #maybeFetchViewportTiles() {
    if (
      this.#stopped ||
      !this.#tiff ||
      !this.#pyramidLevels.length ||
      this.#fullWidth <= 0 ||
      this.#fullHeight <= 0
    ) {
      return;
    }

    const view = this.#map.getView();
    const size = this.#map.getSize();
    const res = view.getResolution();
    if (!view.getCenter() || !size || !res || size[0] <= 0 || size[1] <= 0) {
      return;
    }

    const viewExtent = view.calculateExtent(size) as Extent;
    const [minX, minY, maxX, maxY] = this.#imageExtent;
    const spanX = Math.max(maxX - minX, 1e-9);
    const spanY = Math.max(maxY - minY, 1e-9);

    // Clip viewport to full image bounds
    const clipX0 = Math.max(minX, viewExtent[0]);
    const clipY0 = Math.max(minY, viewExtent[1]);
    const clipX1 = Math.min(maxX, viewExtent[2]);
    const clipY1 = Math.min(maxY, viewExtent[3]);
    if (clipX1 <= clipX0 || clipY1 <= clipY0) return;

    const fullUnitsPerPxX = spanX / this.#fullWidth;
    const fullUnitsPerPxY = spanY / this.#fullHeight;
    const dpr = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);

    // Desired native-image pixel window for the visible area
    const visCol0 = Math.max(
      0,
      Math.floor(((clipX0 - minX) / spanX) * this.#fullWidth),
    );
    const visCol1 = Math.min(
      this.#fullWidth,
      Math.ceil(((clipX1 - minX) / spanX) * this.#fullWidth),
    );
    const visRow0 = Math.max(
      0,
      Math.floor(((maxY - clipY1) / spanY) * this.#fullHeight),
    );
    const visRow1 = Math.min(
      this.#fullHeight,
      Math.ceil(((maxY - clipY0) / spanY) * this.#fullHeight),
    );
    if (visCol1 <= visCol0 || visRow1 <= visRow0) return;

    const nativePxPerCssPx = Math.max(
      res / fullUnitsPerPxX,
      res / fullUnitsPerPxY,
    );
    // Ideal texels per native image pixel (never upscale above native 1.0)
    const desiredScale = Math.min(1, dpr / Math.max(nativePxPerCssPx, 1e-6));

    // Check if the currently loaded window already covers the viewport sharply with healthy margin
    if (
      this.#loadedWindow &&
      this.#loadedTexSize[0] > 0 &&
      this.#loadedTexSize[1] > 0
    ) {
      const lw = this.#loadedWindow;
      const coversViewport =
        visCol0 >= lw.col0 &&
        visCol1 <= lw.col1 &&
        visRow0 >= lw.row0 &&
        visRow1 <= lw.row1;
      const loadedScaleX =
        this.#loadedTexSize[0] / Math.max(lw.col1 - lw.col0, 1);
      const loadedScaleY =
        this.#loadedTexSize[1] / Math.max(lw.row1 - lw.row0, 1);
      const loadedScale = Math.min(loadedScaleX, loadedScaleY);
      const sharpEnough =
        loadedScale >= desiredScale * 0.72 || loadedScale >= 0.99;

      // Edge-proximity prefetch: if user pans within 15% of a non-boundary edge,
      // refresh the centered window proactively before they pan out of bounds.
      const marginX = (visCol1 - visCol0) * 0.15;
      const marginY = (visRow1 - visRow0) * 0.15;
      const nearEdge =
        (lw.col0 > 0 && visCol0 - lw.col0 < marginX) ||
        (lw.col1 < this.#fullWidth && lw.col1 - visCol1 < marginX) ||
        (lw.row0 > 0 && visRow0 - lw.row0 < marginY) ||
        (lw.row1 < this.#fullHeight && lw.row1 - visRow1 < marginY);

      if (coversViewport && sharpEnough && !nearEdge) {
        return;
      }
    }

    // Add 50% overscan padding around visible window (clamped to full image)
    const padX = Math.round((visCol1 - visCol0) * 0.5);
    const padY = Math.round((visRow1 - visRow0) * 0.5);
    const col0 = Math.max(0, visCol0 - padX);
    const row0 = Math.max(0, visRow0 - padY);
    const col1 = Math.min(this.#fullWidth, visCol1 + padX);
    const row1 = Math.min(this.#fullHeight, visRow1 + padY);
    const targetWin: PixelWindow = { col0, row0, col1, row1 };

    // Fast restore from cached full-image overview when zoomed out to the full scene
    const ov = this.#overviewCache;
    if (
      ov &&
      col0 <= 0 &&
      row0 <= 0 &&
      col1 >= this.#fullWidth &&
      row1 >= this.#fullHeight
    ) {
      const ovScale = Math.min(
        ov.texSize[0] / Math.max(this.#fullWidth, 1),
        ov.texSize[1] / Math.max(this.#fullHeight, 1),
      );
      if (ovScale >= desiredScale * 0.72 || ovScale >= 0.99) {
        this.#tileAbort?.abort();
        this.#tileAbort = null;
        this.#tileRequestId++;
        this.#swapIntoPipeline(
          { ...ov.image, data: ov.image.data.slice() },
          ov.window,
          ov.texSize,
        );
        this.isLoadingImage = false;
        return;
      }
    }

    // Abort stale in-flight tile fetch before issuing a new one
    this.#tileAbort?.abort();
    const controller = new AbortController();
    this.#tileAbort = controller;
    const requestId = ++this.#tileRequestId;
    this.isLoadingImage = true;
    try {
      await this.#fetchWindowIntoPipeline(targetWin, requestId, {
        desiredScale,
        signal: controller.signal,
      });
    } catch (e) {
      if (this.#isAbortError(e, controller.signal)) return;
      if (requestId === this.#tileRequestId) {
        this.error =
          e instanceof Error
            ? `Tile load error: ${e.message}`
            : "Tile load error";
      }
    } finally {
      if (requestId === this.#tileRequestId) {
        this.#tileAbort = null;
        this.isLoadingImage = false;
      }
    }
  }

  #swapIntoPipeline(
    deep: DeepImage,
    exactWin: PixelWindow,
    texSize: [number, number],
  ) {
    this.#loadedImage = deep;
    this.#loadedWindow = exactWin;
    this.#loadedTexSize = texSize;

    // Fast path reuses existing DataTexture, RenderTargets, shaders, and compute passes
    const updatedInPlace = this.#pipeline.updateImageData(deep);
    if (!updatedInPlace) {
      this.#pipeline.setImage(deep);
      this.isDeepPath = this.#pipeline.isDeepPath;
      this.#pipeline.setInterpolation(this.interpolation);
      this.#pipeline.setConvolution(
        buildConvSnapshot(this.convSteps, this.convSpace),
      );
      this.#pipeline.setRadiometricParams(this.#radiometricParams);
      if (this.#lastCdfLut) {
        this.#pipeline.setCdfLut(this.#lastCdfLut);
      }
      this.#pipeline.setRampLut(buildLut(getRampDef(this.rampId)));
    }

    this.#pipeline.setRowMapping(exactWin.row0, exactWin.row1 - exactWin.row0);
    this.#pipeline.setParams(this.#buildPipelineParams());
    this.#pipeline.setInterpolation(this.interpolation);

    // Update loadedExtent atomically with the texture before a single combined render
    this.#layer.setLoadedExtent(this.#windowToExtent(exactWin));
    this.#pipeline.renderSync("all");
    this.#layer.changed();

    // Update Pass D / fallback histogram without triggering a second Pass C draw
    if (!this.#renderInFlight) {
      this.#renderInFlight = true;
      this.#pipeline
        .computeDisplayHistogram()
        .then((hist) => {
          if (!this.#stopped) {
            this.displayHistogram = hist;
          }
        })
        .catch(() => {
          // Non-fatal histogram update error
        })
        .finally(() => {
          this.#renderInFlight = false;
          const next = this.#renderQueued;
          this.#renderQueued = null;
          if (next && !this.#stopped) {
            this.applyParams(next);
          }
        });
    }
  }

  async #fetchWindowIntoPipeline(
    win: PixelWindow,
    requestId: number,
    options: {
      isOverview?: boolean;
      desiredScale?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<boolean> {
    if (!this.#pyramidLevels.length || this.#stopped) return false;

    const winW = Math.max(1, win.col1 - win.col0);
    const winH = Math.max(1, win.row1 - win.row0);
    const maxDim = isSoftwareGl ? 1024 : 2048;

    let outW: number;
    let outH: number;
    if (options.isOverview) {
      const scale = Math.min(1, maxDim / Math.max(winW, winH, 1));
      outW = Math.max(1, Math.round(winW * scale));
      outH = Math.max(1, Math.round(winH * scale));
    } else {
      [outW, outH] = this.#computeTargetSize(win, options.desiredScale ?? 1);
    }

    // Pick the smallest COG overview pyramid level whose corresponding window
    // still provides >= outW × outH pixels (minimizes HTTP range requests while
    // keeping full native sharpness when zoomed in!).
    let chosen = this.#pyramidLevels[0];
    for (let i = this.#pyramidLevels.length - 1; i >= 0; i--) {
      const lvl = this.#pyramidLevels[i];
      const lvlWinW = (winW / this.#fullWidth) * lvl.width;
      const lvlWinH = (winH / this.#fullHeight) * lvl.height;
      if (lvlWinW >= outW * 0.98 && lvlWinH >= outH * 0.98) {
        chosen = lvl;
        break;
      }
    }

    const sx = chosen.width / this.#fullWidth;
    const sy = chosen.height / this.#fullHeight;
    const lc0 = Math.max(
      0,
      Math.min(chosen.width - 1, Math.floor(win.col0 * sx)),
    );
    const lr0 = Math.max(
      0,
      Math.min(chosen.height - 1, Math.floor(win.row0 * sy)),
    );
    const lc1 = Math.max(
      lc0 + 1,
      Math.min(chosen.width, Math.ceil(win.col1 * sx)),
    );
    const lr1 = Math.max(
      lr0 + 1,
      Math.min(chosen.height, Math.ceil(win.row1 * sy)),
    );

    // Snap window bounds back to exact full-image coordinates represented by [lc0..lc1, lr0..lr1]
    const exactWin: PixelWindow = {
      col0: lc0 / sx,
      row0: lr0 / sy,
      col1: lc1 / sx,
      row1: lr1 / sy,
    };

    const maxBandIdx = Math.max(0, this.#rawSamples - 1);
    const rBand = Math.max(0, Math.min(maxBandIdx, this.bandMapping[0]));
    const gBand = Math.max(0, Math.min(maxBandIdx, this.bandMapping[1]));
    const bBand = Math.max(0, Math.min(maxBandIdx, this.bandMapping[2]));
    const mono = this.isComplex || (rBand === gBand && gBand === bBand);

    // Fetch only the unique selected sample indices (up to 3) from cached GeoTIFF blocks
    const samples = this.isComplex
      ? [0, 1]
      : Array.from(new Set([rBand, gBand, bBand]));

    const rasters = await chosen.image.readRasters({
      window: [lc0, lr0, lc1, lr1],
      samples,
      width: outW,
      height: outH,
      pool: this.#geotiffPool,
      signal: options.signal,
    });

    if (
      this.#stopped ||
      options.signal?.aborted ||
      requestId !== this.#tileRequestId
    ) {
      return false;
    }

    const total = outW * outH;
    const floatLen = total * 4;
    let rgba: Float32Array;
    if (options.isOverview) {
      // Dedicated buffer so cached overview is never overwritten by panning tiles
      rgba = new Float32Array(floatLen);
    } else if (this.#rgbaScratch && this.#rgbaScratch.length === floatLen) {
      rgba = this.#rgbaScratch;
    } else {
      rgba = new Float32Array(floatLen);
      this.#rgbaScratch = rgba;
    }

    if (this.isComplex) {
      const rArr = rasters[0] as unknown as ArrayLike<number>;
      const gArr = (rasters[1] ?? rasters[0]) as unknown as ArrayLike<number>;
      for (let i = 0; i < total; i++) {
        const o = i * 4;
        const rv = rArr[i];
        const gv = gArr[i];
        rgba[o] = Number.isFinite(rv) ? rv : 0;
        rgba[o + 1] = Number.isFinite(gv) ? gv : 0;
        rgba[o + 2] = 0;
        rgba[o + 3] = 1;
      }
    } else if (mono) {
      const rArr = rasters[0] as unknown as ArrayLike<number>;
      const invR = 1 / normalizeTypedArrayValue(rArr, this.#bitsPerSample);
      for (let i = 0; i < total; i++) {
        const o = i * 4;
        const rv = rArr[i];
        const v = Number.isFinite(rv) ? rv * invR : 0;
        rgba[o] = v;
        rgba[o + 1] = v;
        rgba[o + 2] = v;
        rgba[o + 3] = 1;
      }
    } else {
      const rSlot = Math.max(0, samples.indexOf(rBand));
      const gSlot = Math.max(0, samples.indexOf(gBand));
      const bSlot = Math.max(0, samples.indexOf(bBand));
      const rArr = rasters[rSlot] as unknown as ArrayLike<number>;
      const gArr = rasters[gSlot] as unknown as ArrayLike<number>;
      const bArr = rasters[bSlot] as unknown as ArrayLike<number>;
      const invR = 1 / normalizeTypedArrayValue(rArr, this.#bitsPerSample);
      const invG = 1 / normalizeTypedArrayValue(gArr, this.#bitsPerSample);
      const invB = 1 / normalizeTypedArrayValue(bArr, this.#bitsPerSample);
      for (let i = 0; i < total; i++) {
        const o = i * 4;
        const rv = rArr[i];
        const gv = gArr[i];
        const bv = bArr[i];
        rgba[o] = Number.isFinite(rv) ? rv * invR : 0;
        rgba[o + 1] = Number.isFinite(gv) ? gv * invG : 0;
        rgba[o + 2] = Number.isFinite(bv) ? bv * invB : 0;
        rgba[o + 3] = 1;
      }
    }

    const deep: DeepImage = {
      width: outW,
      height: outH,
      data: rgba,
      bitDepth: this.#bitsPerSample,
      bandCount: mono ? 1 : 3,
      isComplex: this.isComplex,
    };

    if (options.isOverview) {
      this.#overviewCache = {
        image: { ...deep, data: rgba.slice() },
        window: exactWin,
        texSize: [outW, outH],
      };
    }

    this.#swapIntoPipeline(deep, exactWin, [outW, outH]);
    return true;
  }

  #pipelineBoundsMode(): 0 | 1 | 2 {
    if (this.boundsMode === "histeq") return 1;
    if (
      this.boundsMode === "sar_db" ||
      (this.isComplex && this.boundsMode !== "manual")
    ) {
      return 2;
    }
    return 0;
  }

  #buildPipelineParams(): PipelineParams {
    const b0 = this.manualBounds[0] ?? { min: 0, max: 1 };
    const b1 = this.singleBand ? b0 : (this.manualBounds[1] ?? b0);
    const b2 = this.singleBand ? b0 : (this.manualBounds[2] ?? b0);

    return {
      exposure: this.#enhancement.exposure,
      brightness: this.#enhancement.brightness,
      contrast: this.#enhancement.contrast,
      saturation: this.#enhancement.saturation,
      gamma: this.#enhancement.gamma,
      sigmoidAmount: this.sigmoidAmount,
      sigmoidMid: this.sigmoidMid,
      sharpen: this.sharpen,
      denoise: this.denoise,
      histLo: Math.max(0, Math.min(0.99, this.histLo)),
      histHi: Math.max(
        Math.min(0.99, this.histLo) + 0.01,
        Math.min(1, this.histHi),
      ),
      blackR: b0.min,
      blackG: b1.min,
      blackB: b2.min,
      whiteR: Math.max(b0.max, b0.min + 1e-4),
      whiteG: Math.max(b1.max, b1.min + 1e-4),
      whiteB: Math.max(b2.max, b2.min + 1e-4),
      boundsMode: this.#pipelineBoundsMode(),
      curveMode: this.curveMode,
      curveStrength: this.curveStrength,
      midtone: this.midtone,
      singleBand: this.singleBand,
      isComplex: this.isComplex,
      useRadiometric: this.radiometricEnabled,
      bitDepth: this.bitDepth,
      dither: this.dither,
      invert: this.invert,
      useRamp: this.isMonoDisplay && this.rampId !== DEFAULT_RAMP_ID,
    };
  }

  setRamp(rampId: string) {
    this.rampId = rampId;
    this.#pipeline.setRampLut(buildLut(getRampDef(rampId)));
    this.applyParams("tonal");
  }

  setInvert(invert: boolean) {
    this.invert = invert;
    this.applyParams("tonal");
  }

  applyParams(stage: "all" | "conv" | "tonal" | "display" = "tonal") {
    if (!this.#pipeline.isInitialized || !this.#loadedImage) return;
    this.#pipeline.setParams(this.#buildPipelineParams());
    this.#pipeline.setInterpolation(this.interpolation);
    this.#layer.changed();

    if (this.#renderInFlight) {
      // Coalesce pending work keeping the broadest stage required
      const rank = { display: 0, tonal: 1, conv: 2, all: 3 };
      if (!this.#renderQueued || rank[stage] > rank[this.#renderQueued]) {
        this.#renderQueued = stage;
      }
      return;
    }

    this.#renderInFlight = true;
    this.#pipeline
      .render(stage)
      .then((hist) => {
        if (!this.#stopped) {
          this.displayHistogram = hist;
        }
      })
      .catch(() => {
        // Non-fatal GPU render error
      })
      .finally(() => {
        this.#renderInFlight = false;
        const next = this.#renderQueued;
        this.#renderQueued = null;
        if (next && !this.#stopped) {
          this.applyParams(next);
        }
      });
  }

  setBoundsMode(mode: BoundsMode) {
    this.boundsMode = mode;
    if (mode === "manual") {
      this.locked = true;
      this.applyParams("tonal");
      return;
    }
    this.locked = false;
    this.applyParams("tonal");
    this.recompute();
  }

  setManualBound(bandIndex: number, key: "min" | "max", value: number) {
    const next = this.manualBounds.map((b, idx) =>
      idx === bandIndex ? { ...b, [key]: value } : b,
    );
    this.manualBounds = next;
    this.boundsMode = "manual";
    this.locked = true;
    this.applyParams("tonal");
  }

  setInterpolation(mode: Interpolation) {
    this.interpolation = mode;
    this.#pipeline.setInterpolation(mode);
    this.#layer.changed();
  }

  setRadiometricEnabled(enabled: boolean) {
    this.radiometricEnabled = enabled;
    this.applyParams("tonal");
    if (!this.locked) this.recompute();
  }

  /** Change the GeoTIFF band displayed in the Red (0), Green (1), or Blue (2) channel. */
  async setBandMapping(channel: 0 | 1 | 2, bandIndex: number) {
    if (this.isComplex || this.#rawSamples <= 0) return;
    const clamped = Math.max(
      0,
      Math.min(this.#rawSamples - 1, Math.floor(bandIndex)),
    );
    if (this.bandMapping[channel] === clamped) return;

    const next: [number, number, number] = [...this.bandMapping];
    next[channel] = clamped;
    this.bandMapping = next;
    this.singleBand = this.isMonoDisplay;

    if (
      !this.#tiff ||
      !this.#pyramidLevels.length ||
      this.#fullWidth <= 0 ||
      this.#fullHeight <= 0
    ) {
      return;
    }

    const activeWin: PixelWindow = this.#loadedWindow ?? {
      col0: 0,
      row0: 0,
      col1: this.#fullWidth,
      row1: this.#fullHeight,
    };
    const isFull =
      activeWin.col0 <= 0 &&
      activeWin.row0 <= 0 &&
      activeWin.col1 >= this.#fullWidth &&
      activeWin.row1 >= this.#fullHeight;

    // Invalidate overview cache so zooming back out reflects the new band selection
    this.#overviewCache = null;
    this.#tileAbort?.abort();
    const controller = new AbortController();
    this.#tileAbort = controller;
    const requestId = ++this.#tileRequestId;
    this.isLoadingImage = true;

    try {
      const ok = await this.#fetchWindowIntoPipeline(activeWin, requestId, {
        isOverview: isFull,
        signal: controller.signal,
      });
      if (ok && !this.#stopped) {
        this.recompute();
      }
    } catch (e) {
      if (
        !this.#isAbortError(e, controller.signal) &&
        requestId === this.#tileRequestId
      ) {
        this.error =
          e instanceof Error
            ? `Band update failed: ${e.message}`
            : "Band update failed";
      }
    } finally {
      if (requestId === this.#tileRequestId) {
        this.#tileAbort = null;
        this.isLoadingImage = false;
      }
    }
  }

  setConvSpace(space: ConvSpace) {
    if (this.convSpace === space) return;
    this.convSpace = space;
    const isSrgb = space === "srgb";
    this.convSteps = this.convSteps.map((s) => ({
      ...s,
      encodeIn: isSrgb,
      decodeOut: isSrgb,
    }));
    this.#pipeline.setConvolution(buildConvSnapshot(this.convSteps, space));
    this.applyParams("conv");
  }

  addConvPreset(presetId: string) {
    if (this.convSteps.length >= MAX_FILTERS) return;
    const step = createConvStepFromPreset(presetId, this.convSpace);
    this.convSteps = [...this.convSteps, step];
    this.#pipeline.setConvolution(
      buildConvSnapshot(this.convSteps, this.convSpace),
    );
    this.applyParams("conv");
  }

  addCustomConvStep(size: KernelSize = 3) {
    if (this.convSteps.length >= MAX_FILTERS) return;
    const step = createCustomConvStep(size, this.convSpace);
    this.convSteps = [...this.convSteps, step];
    this.#pipeline.setConvolution(
      buildConvSnapshot(this.convSteps, this.convSpace),
    );
    this.applyParams("conv");
  }

  duplicateConvStep(stepId: string) {
    if (this.convSteps.length >= MAX_FILTERS) return;
    const idx = this.convSteps.findIndex((s) => s.id === stepId);
    if (idx === -1) return;
    const src = this.convSteps[idx];
    const copy: ConvStep = {
      ...src,
      id: crypto.randomUUID(),
      weights: [...src.weights],
      name: `${src.name} copy`,
    };
    const next = [...this.convSteps];
    next.splice(idx + 1, 0, copy);
    this.convSteps = next;
    this.#pipeline.setConvolution(
      buildConvSnapshot(this.convSteps, this.convSpace),
    );
    this.applyParams("conv");
  }

  moveConvStep(stepId: string, dir: -1 | 1) {
    const idx = this.convSteps.findIndex((s) => s.id === stepId);
    const target = idx + dir;
    if (idx === -1 || target < 0 || target >= this.convSteps.length) return;
    const next = [...this.convSteps];
    [next[idx], next[target]] = [next[target], next[idx]];
    this.convSteps = next;
    this.#pipeline.setConvolution(
      buildConvSnapshot(this.convSteps, this.convSpace),
    );
    this.applyParams("conv");
  }

  removeConvStep(stepId: string) {
    this.convSteps = this.convSteps.filter((s) => s.id !== stepId);
    this.#pipeline.setConvolution(
      buildConvSnapshot(this.convSteps, this.convSpace),
    );
    this.applyParams("conv");
  }

  toggleConvStep(stepId: string, enabled?: boolean) {
    this.convSteps = this.convSteps.map((s) =>
      s.id === stepId ? { ...s, enabled: enabled ?? !s.enabled } : s,
    );
    this.#pipeline.setConvolution(
      buildConvSnapshot(this.convSteps, this.convSpace),
    );
    this.applyParams("conv");
  }

  updateConvStep(stepId: string, patch: Partial<Omit<ConvStep, "id">>) {
    this.convSteps = this.convSteps.map((s) =>
      s.id === stepId ? { ...s, ...patch } : s,
    );
    this.#pipeline.setConvolution(
      buildConvSnapshot(this.convSteps, this.convSpace),
    );
    this.applyParams("conv");
  }

  reset() {
    this.boundsMode = this.isComplex ? "sar_db" : "percentile";
    this.curveMode = 0;
    this.lowPercentile = 2;
    this.highPercentile = 98;
    this.sigmaMultiplier = 2.5;
    this.midtone = 0.5;
    this.curveStrength = 5;
    this.denoise = 0;
    this.sharpen = 0;
    this.convSpace = "srgb";
    this.convSteps = [];
    this.sigmoidAmount = 0;
    this.sigmoidMid = 0.5;
    this.bitDepth = 16;
    this.dither = 0;
    this.histLo = 0;
    this.histHi = 1;
    this.invert = false;
    this.rampId = DEFAULT_RAMP_ID;
    this.#pipeline.setRampLut(buildLut(getRampDef(DEFAULT_RAMP_ID)));
    this.interpolation = DEFAULT_INTERPOLATION;
    this.locked = false;
    this.autoVisible = true;
    this.manualBounds = this.isComplex
      ? [
          { min: -30, max: 0 },
          { min: -30, max: 0 },
          { min: -30, max: 0 },
        ]
      : [
          { min: 0, max: 1 },
          { min: 0, max: 1 },
          { min: 0, max: 1 },
        ];
    this.#pipeline.setConvolution(buildConvSnapshot([], this.convSpace));
    this.#pipeline.setInterpolation(this.interpolation);
    this.applyParams("all");
    this.recompute();
  }

  recompute() {
    this.#scheduleRecompute(0);
  }

  #scheduleRecompute(delay = this.#debounceMs) {
    if (this.#debounceTimer) clearTimeout(this.#debounceTimer);
    this.#debounceTimer = setTimeout(() => {
      void this.#dispatchStats();
    }, delay);
  }

  async #dispatchStats() {
    if (this.#stopped || !this.#loadedImage) return;
    const view = this.#map.getView();
    const size = this.#map.getSize();
    if (!view.getCenter() || !size) return;

    const viewExtent = view.calculateExtent(size) as Extent;
    const [imgW, imgH] = this.#pipeline.imageSize;
    const activeExtent = this.#layer.loadedExtent;
    const region = this.autoVisible
      ? olExtentToPixelRegion(viewExtent, activeExtent, imgW, imgH)
      : { x0: 0, y0: 0, x1: imgW, y1: imgH };

    const requestId = crypto.randomUUID();
    this.#pendingRequestId = requestId;
    this.isComputing = true;

    // When autoVisible is false and we have the cached full-image overview,
    // compute stats directly over the entire scene so panning doesn't shift bounds.
    if (!this.autoVisible && !this.isComplex && this.#overviewCache) {
      const ov = this.#overviewCache.image;
      const hist = this.#computeExtentHistogramFromCpu(ov, {
        x0: 0,
        y0: 0,
        x1: ov.width,
        y1: ov.height,
      });
      if (requestId === this.#pendingRequestId && !this.#stopped) {
        this.#applyExtentHistogram(hist, requestId, false);
        return;
      }
    }

    // WebGPU fast path: Pass E 4096×4 fine extent histogram compute on GPU
    // (SAR complex images always use the worker for exact dB + radiometric math.)
    if (this.#pipeline.hasCompute && !this.isComplex && region) {
      try {
        const hist = await this.#pipeline.computeExtent(region);
        if (hist && requestId === this.#pendingRequestId && !this.#stopped) {
          this.#applyExtentHistogram(hist, requestId, this.autoVisible);
          return;
        }
      } catch {
        // Fall through to local CPU / Web Worker
      }
    }

    // WebGL2 fast path for EO imagery: compute 4096×4 histogram directly from the
    // already-loaded CPU mirror to avoid duplicate HTTP range fetches in the worker.
    if (!this.isComplex && region && this.#loadedImage) {
      const hist = this.#computeExtentHistogramFromCpu(
        this.#loadedImage,
        region,
      );
      if (requestId === this.#pendingRequestId && !this.#stopped) {
        this.#applyExtentHistogram(hist, requestId, this.autoVisible);
        return;
      }
    }

    // SAR / fallback: delegate to Web Worker
    if (!this.#worker) {
      this.isComputing = false;
      return;
    }

    let pixelRegion: PixelRegion | null = null;
    if (
      this.coordMode === "rpc_pixel" &&
      this.#fullWidth > 0 &&
      this.#fullHeight > 0
    ) {
      pixelRegion = olExtentToPixelRegion(
        viewExtent,
        this.#imageExtent,
        this.#fullWidth,
        this.#fullHeight,
      );
    }

    const request: BandStretchRequest = {
      requestId,
      url: this.#url,
      extent:
        this.coordMode === "projected"
          ? [viewExtent[0], viewExtent[1], viewExtent[2], viewExtent[3]]
          : null,
      pixelRegion,
      sampleSize: this.#sampleSize,
      boundsMode: this.boundsMode,
      lowPercentile: this.lowPercentile,
      highPercentile: this.highPercentile,
      sigmaMultiplier: this.sigmaMultiplier,
      isComplex: this.isComplex,
      useRadiometric: this.radiometricEnabled,
      radiometricParams: this.#radiometricParams,
    };

    this.#worker.postMessage(request);
  }

  #computeExtentHistogramFromCpu(
    src: DeepImage,
    region: PixelRegion,
  ): Uint32Array {
    const hist = new Uint32Array(EBINS * CHANNELS);
    const w = src.width;
    const h = src.height;
    const data = src.data;
    const x0 = Math.max(0, Math.min(w - 1, Math.floor(region.x0)));
    const y0 = Math.max(0, Math.min(h - 1, Math.floor(region.y0)));
    const x1 = Math.max(x0 + 1, Math.min(w, Math.ceil(region.x1)));
    const y1 = Math.max(y0 + 1, Math.min(h, Math.ceil(region.y1)));
    const rw = x1 - x0;
    const rh = y1 - y0;
    const target = Math.max(64, this.#sampleSize);
    const stepX = Math.max(1, Math.floor(rw / target));
    const stepY = Math.max(1, Math.floor(rh / target));

    const enc = (x: number) => {
      if (x <= 0) return 0;
      const v =
        x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
      return v >= 1 ? 1 : v;
    };

    for (let y = y0; y < y1; y += stepY) {
      const rowBase = y * w;
      for (let x = x0; x < x1; x += stepX) {
        const o = (rowBase + x) * 4;
        const r = enc(data[o]);
        const g = enc(data[o + 1]);
        const b = enc(data[o + 2]);
        const luma = r * 0.2126 + g * 0.7152 + b * 0.0722;
        hist[Math.min(EBINS - 1, (r * EBINS) | 0)]++;
        hist[EBINS + Math.min(EBINS - 1, (g * EBINS) | 0)]++;
        hist[EBINS * 2 + Math.min(EBINS - 1, (b * EBINS) | 0)]++;
        hist[EBINS * 3 + Math.min(EBINS - 1, (luma * EBINS) | 0)]++;
      }
    }
    return hist;
  }

  #recordExtentStats(
    bands: BandStretch[],
    singleBand: boolean,
    isRegion: boolean,
  ) {
    if (!bands.length) return;
    const b0 = bands[0];
    const b1 = singleBand ? b0 : (bands[1] ?? b0);
    const b2 = singleBand ? b0 : (bands[2] ?? b0);
    const summary = {
      black: [b0.min, b1.min, b2.min] as [number, number, number],
      white: [b0.max, b1.max, b2.max] as [number, number, number],
    };
    if (isRegion) {
      this.regionExtentStats = summary;
      if (!this.imageExtentStats) {
        this.imageExtentStats = summary;
      }
    } else {
      this.imageExtentStats = summary;
    }
  }

  #applyExtentHistogram(hist: Uint32Array, requestId: string, isRegion = true) {
    this.extentHistogram = hist;
    const bands = computeStatsFromHistogram(hist, EBINS, {
      boundsMode: this.boundsMode,
      lowPercentile: this.lowPercentile,
      highPercentile: this.highPercentile,
      sigmaMultiplier: this.sigmaMultiplier,
      singleBand: this.singleBand,
      isComplex: this.isComplex,
    });
    const cdfLut = buildCdfLutFromHistogram(hist, EBINS, this.singleBand);
    this.#lastCdfLut = cdfLut;
    this.#pipeline.setCdfLut(cdfLut);
    this.#recordExtentStats(bands, this.singleBand, isRegion);
    this.#applyStretchBands(bands, this.singleBand, this.isComplex);
    this.lastStretch = {
      type: "result",
      requestId,
      bands,
      singleBand: this.singleBand,
      isComplex: this.isComplex,
      histogram: hist,
      cdfLut,
    };
    this.isComputing = false;
  }

  #handleWorkerMessage(
    event: MessageEvent<BandStretchResult | BandStretchError>,
  ) {
    const msg = event.data;
    if (msg.requestId !== this.#pendingRequestId) return;
    this.isComputing = false;

    if (msg.type === "error") {
      this.error = msg.message;
      return;
    }

    this.lastStretch = msg;
    this.extentHistogram = msg.histogram;
    this.#lastCdfLut = msg.cdfLut;
    this.#pipeline.setCdfLut(msg.cdfLut);
    this.#recordExtentStats(msg.bands, msg.singleBand, this.autoVisible);
    this.#applyStretchBands(msg.bands, msg.singleBand, msg.isComplex);
  }

  #applyStretchBands(
    bands: BandStretch[],
    singleBand: boolean,
    _isComplex: boolean,
  ) {
    if (this.locked || !bands.length) return;
    const b0 = bands[0];
    const b1 = singleBand ? b0 : (bands[1] ?? b0);
    const b2 = singleBand ? b0 : (bands[2] ?? b0);
    this.manualBounds = [
      { min: b0.min, max: b0.max },
      { min: b1.min, max: b1.max },
      { min: b2.min, max: b2.max },
    ];
    this.applyParams("tonal");
  }

  async pickPixelAtOlCoord(
    coord: [number, number],
  ): Promise<PickedPixelReadout | null> {
    if (!this.#pipeline.isInitialized) return null;
    const [imgW, imgH] = this.#pipeline.imageSize;
    if (imgW <= 0 || imgH <= 0) return null;

    const activeExtent = this.#layer.loadedExtent;
    const [tx, ty] = olCoordToTexel(
      coord,
      activeExtent,
      this.coordMode,
      imgW,
      imgH,
    );
    if (tx < 0 || ty < 0 || tx >= imgW || ty >= imgH) return null;

    const sample = await this.#pipeline.pickPixel(tx, ty);
    if (!sample) return null;

    const fullX = this.#loadedWindow
      ? Math.round(
          this.#loadedWindow.col0 +
            (tx / imgW) * (this.#loadedWindow.col1 - this.#loadedWindow.col0),
        )
      : this.#fullWidth > 0
        ? Math.round((tx / imgW) * this.#fullWidth)
        : Math.floor(tx);
    const fullY = this.#loadedWindow
      ? Math.round(
          this.#loadedWindow.row0 +
            (ty / imgH) * (this.#loadedWindow.row1 - this.#loadedWindow.row0),
        )
      : this.#fullHeight > 0
        ? Math.round((ty / imgH) * this.#fullHeight)
        : Math.floor(ty);

    let projected: RpcProjectedCoord | null = null;
    if (this.coordMode === "rpc_pixel" && this.#rpcClient) {
      projected = await this.#rpcClient.pixelToProjected(this.#imageInfo.id, {
        pixel: fullX,
        line: fullY,
      });
    }

    const readout: PickedPixelReadout = {
      imageX: fullX,
      imageY: fullY,
      adjusted: sample.adjusted,
      original: sample.original,
      projected,
    };
    this.pickedPixel = readout;
    return readout;
  }

  async exportOutput() {
    return this.#pipeline.readOutput();
  }
}
