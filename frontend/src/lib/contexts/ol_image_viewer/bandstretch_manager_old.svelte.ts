import type { Map } from "ol";
import type WebGLTileLayer from "ol/layer/WebGLTile";
import { unlistenByKey, type EventsKey } from "ol/events";
import type {
  BandStretchRequest,
  BandStretchResult,
  BandStretchError,
  BandStretch,
  Extent,
} from "#lib/workers/bandstretch.worker.js";
import type { BandStatistics } from "#lib/utils/types.js";
import {
  defaultEnhancement,
  type Enhancement,
} from "#lib/contexts/ol_image_viewer/styling.js";

const LOG10_SCALE = 10 / Math.LN10;

export function isComplexBand(band: BandStatistics): boolean {
  return band.data_type.toLowerCase().startsWith("c");
}

function initialBandRange(band: BandStatistics | undefined): BandStretch {
  if (!band) {
    return { min: 0, max: 1, isLog: false };
  }
  if (isComplexBand(band)) {
    const amplitudeScale = band.stddev * Math.SQRT2;
    const maxAmp = Math.max(amplitudeScale * 4, 1);
    // Match the worker's 10 * log10(|z|^2) power dB scale
    const maxDb = 20 * Math.log10(maxAmp);
    const minDb = Math.max(maxDb - 40, -30);
    return { min: minDb, max: maxDb, isLog: true };
  }
  return { min: band.min, max: band.max, isLog: false };
}

/**
 * Shared enhancement stage applied in linear display space [0, 1].
 * Guards pow(0, exp) and division by zero for strict WebGL ES safety.
 */
function applyEnhancementPipeline(
  raw: { r: unknown; g: unknown; b: unknown },
  singleBand: boolean,
): unknown[] {
  const safeGamma = ["max", ["var", "gamma"], 0.01];
  const invGamma = ["/", 1, safeGamma];

  const exposeAndGamma = (channel: unknown) => [
    "^",
    ["clamp", ["*", channel, ["^", 2, ["var", "exposure"]]], 0.0001, 1],
    invGamma,
  ];

  const gammaExposed = {
    r: exposeAndGamma(raw.r),
    g: exposeAndGamma(raw.g),
    b: exposeAndGamma(raw.b),
  };

  const saturated = singleBand
    ? gammaExposed
    : (() => {
        const luma = [
          "+",
          ["*", 0.2126, gammaExposed.r],
          ["*", 0.7152, gammaExposed.g],
          ["*", 0.0722, gammaExposed.b],
        ];
        const saturate = (channel: unknown) => [
          "clamp",
          ["+", luma, ["*", ["var", "saturation"], ["-", channel, luma]]],
          0,
          1,
        ];
        return {
          r: saturate(gammaExposed.r),
          g: saturate(gammaExposed.g),
          b: saturate(gammaExposed.b),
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

  return [
    "array",
    enhance(saturated.r),
    enhance(saturated.g),
    enhance(saturated.b),
    1,
  ];
}

function buildBandVariables(
  bands: BandStretch[],
  singleBand: boolean,
  isComplex: boolean,
): Record<string, number> {
  const b1 = bands[0] ?? {
    min: isComplex ? -30 : 0,
    max: isComplex ? 0 : 1,
    isLog: isComplex,
  };
  const b2 = singleBand ? b1 : (bands[1] ?? b1);
  const b3 = singleBand ? b1 : (bands[2] ?? b2);

  return {
    band1Min: Number.isFinite(b1.min) ? b1.min : 0,
    band1Max: Number.isFinite(b1.max) && b1.max > b1.min ? b1.max : b1.min + 1,
    band2Min: Number.isFinite(b2.min) ? b2.min : 0,
    band2Max: Number.isFinite(b2.max) && b2.max > b2.min ? b2.max : b2.min + 1,
    band3Min: Number.isFinite(b3.min) ? b3.min : 0,
    band3Max: Number.isFinite(b3.max) && b3.max > b3.min ? b3.max : b3.min + 1,
  };
}

/**
 * Builds a complete OpenLayers WebGLTileLayer style driven entirely by
 * style variables so BandStretchManager can update viewport percentiles
 * via updateStyleVariables() with ZERO shader recompilation flicker.
 */
export function buildStyleExpression(
  bands: BandStatistics[],
  enhancement: Enhancement = defaultEnhancement,
): { variables: Record<string, number>; color: unknown[] } {
  const isComplex = bands.length > 0 && isComplexBand(bands[0]);
  const singleBand = isComplex ? true : bands.length === 1;

  const initialBands: BandStretch[] = isComplex
    ? [initialBandRange(bands[0])]
    : bands.slice(0, 3).map((b) => initialBandRange(b));

  return buildDynamicStyle({
    bands: initialBands,
    singleBand,
    isComplex,
    enhancement,
  });
}

export function buildDynamicStyle(options: {
  bands: BandStretch[];
  singleBand: boolean;
  isComplex: boolean;
  enhancement: Enhancement;
}): { variables: Record<string, number>; color: unknown[] } {
  const { bands, singleBand, isComplex, enhancement } = options;

  const linearStretch = (slot: 1 | 2 | 3) => {
    const minVar = ["var", `band${slot}Min`];
    const maxVar = ["var", `band${slot}Max`];
    const range = ["max", ["-", maxVar, minVar], 1e-6];
    return ["clamp", ["/", ["-", ["band", slot], minVar], range], 0, 1];
  };

  const logStretch = () => {
    const minDb = ["var", "band1Min"];
    const maxDb = ["var", "band1Max"];
    const rangeDb = ["max", ["-", maxDb, minDb], 1e-6];

    const re = ["band", 1];
    const im = ["band", 2];
    const mag2 = ["+", ["*", re, re], ["*", im, im]];

    // OpenLayers "log" takes ONE argument (natural log ln(x)).
    // Convert ln(mag2) to power dB via: 10 * log10(mag2) = (10 / Math.LN10) * ln(mag2)
    const powerDb = ["*", LOG10_SCALE, ["log", ["max", mag2, 1e-10]]];
    return ["clamp", ["/", ["-", powerDb, minDb], rangeDb], 0, 1];
  };

  const raw = isComplex
    ? (() => {
        const s = logStretch();
        return { r: s, g: s, b: s };
      })()
    : singleBand
      ? (() => {
          const s = linearStretch(1);
          return { r: s, g: s, b: s };
        })()
      : {
          r: linearStretch(1),
          g: linearStretch(bands.length >= 2 ? 2 : 1),
          b: linearStretch(bands.length >= 3 ? 3 : bands.length >= 2 ? 2 : 1),
        };

  return {
    variables: {
      ...enhancement,
      ...buildBandVariables(bands, singleBand, isComplex),
    },
    color: applyEnhancementPipeline(raw, singleBand),
  };
}

export interface BandStretchManagerOptions {
  debounceMs?: number;
  lowPercentile?: number;
  highPercentile?: number;
  sampleSize?: number;
  isComplex?: boolean;
  skipZero?: boolean;
  getEnhancement?: () => Enhancement;
}

export class BandStretchManager {
  isComputing = $state(false);
  lastStretch = $state<BandStretchResult | null>(null);
  error = $state<string | null>(null);

  readonly #layer: WebGLTileLayer;
  readonly #map: Map;
  readonly #url: string;

  #worker: Worker | null = null;
  #pendingRequestId: string | null = null;
  #debounceTimer: ReturnType<typeof setTimeout> | null = null;
  #moveendKey: EventsKey | null = null;
  #sourceChangeKey: EventsKey | null = null;
  #styleTopologyKey: string | null = null;

  #debounceMs: number;
  #lowPercentile: number;
  #highPercentile: number;
  #sampleSize: number;
  #isComplex: boolean;
  #skipZero: boolean | undefined;
  #getEnhancement: () => Enhancement;

  constructor(
    layer: WebGLTileLayer,
    map: Map,
    url: string,
    options: BandStretchManagerOptions = {},
  ) {
    this.#layer = layer;
    this.#map = map;
    this.#url = url;
    this.#debounceMs = options.debounceMs ?? 400;
    this.#lowPercentile = options.lowPercentile ?? 2;
    this.#highPercentile = options.highPercentile ?? 98;
    this.#sampleSize = options.sampleSize ?? 256;
    this.#isComplex = options.isComplex ?? false;
    this.#skipZero = options.skipZero;
    this.#getEnhancement =
      options.getEnhancement ?? (() => ({ ...defaultEnhancement }));
  }

  start() {
    if (this.#worker) return;

    this.#worker = new Worker(
      new URL("../../workers/bandstretch.worker.ts", import.meta.url),
      { type: "module" },
    );

    this.#worker.onmessage = this.#handleMessage.bind(this);
    this.#worker.onerror = (e) => {
      this.error = e.message || "BandStretch worker error";
      this.isComputing = false;
    };

    this.#moveendKey = this.#map.on("moveend", () => this.#scheduleRecompute());

    const source = this.#layer.getSource();
    if (!source || source.getState() === "ready") {
      this.#scheduleRecompute(0);
    } else {
      this.#sourceChangeKey = source.on("change", () => {
        if (source.getState() === "ready") {
          if (this.#sourceChangeKey) {
            unlistenByKey(this.#sourceChangeKey);
            this.#sourceChangeKey = null;
          }
          this.#scheduleRecompute(0);
        }
      });
    }
  }

  stop() {
    if (this.#debounceTimer !== null) {
      clearTimeout(this.#debounceTimer);
      this.#debounceTimer = null;
    }

    if (this.#moveendKey) {
      unlistenByKey(this.#moveendKey);
      this.#moveendKey = null;
    }

    if (this.#sourceChangeKey) {
      unlistenByKey(this.#sourceChangeKey);
      this.#sourceChangeKey = null;
    }

    this.#worker?.terminate();
    this.#worker = null;
    this.#pendingRequestId = null;
    this.#styleTopologyKey = null;
    this.isComputing = false;
  }

  recompute() {
    this.#scheduleRecompute(0);
  }

  #scheduleRecompute(delay = this.#debounceMs) {
    if (this.#debounceTimer !== null) clearTimeout(this.#debounceTimer);
    this.#debounceTimer = setTimeout(() => {
      this.#debounceTimer = null;
      this.#dispatch();
    }, delay);
  }

  #dispatch() {
    const worker = this.#worker;
    if (!worker) return;

    const size = this.#map.getSize();
    const view = this.#map.getView();

    if (!view.getCenter() || !size || size[0] <= 0 || size[1] <= 0) return;

    const extent = view.calculateExtent(size) as Extent;
    if (extent.some((v) => !Number.isFinite(v))) return;

    const requestId = crypto.randomUUID();
    this.#pendingRequestId = requestId;
    this.isComputing = true;
    this.error = null;

    const request: BandStretchRequest = {
      requestId,
      url: this.#url,
      extent,
      sampleSize: this.#sampleSize,
      lowPercentile: this.#lowPercentile,
      highPercentile: this.#highPercentile,
      isComplex: this.#isComplex,
      skipZero: this.#skipZero,
    };

    worker.postMessage(request);
  }

  #handleMessage(event: MessageEvent<BandStretchResult | BandStretchError>) {
    const msg = event.data;

    if (msg.requestId !== this.#pendingRequestId) return;

    this.isComputing = false;

    if (msg.type === "error") {
      this.error = msg.message;
      return;
    }

    // Viewport is panned completely off the GeoTIFF bounds — keep previous stretch.
    if (msg.outOfBounds || msg.bands.length === 0) return;

    this.lastStretch = msg;
    this.#applyStretch(msg);
  }

  #applyStretch(result: BandStretchResult) {
    const topologyKey = `${result.isComplex ? "c" : "r"}:${result.singleBand ? 1 : result.bands.length}`;
    const bandVars = buildBandVariables(
      result.bands,
      result.singleBand,
      result.isComplex,
    );

    if (this.#styleTopologyKey === topologyKey) {
      // Fast path: update uniform variables only (no shader recompile / flicker)
      this.#layer.updateStyleVariables(bandVars);
      return;
    }

    this.#styleTopologyKey = topologyKey;
    const style = buildDynamicStyle({
      bands: result.bands,
      singleBand: result.singleBand,
      isComplex: result.isComplex,
      enhancement: this.#getEnhancement(),
    });
    this.#layer.setStyle(style);
  }
}
