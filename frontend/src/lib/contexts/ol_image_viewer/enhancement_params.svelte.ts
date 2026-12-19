import { getContext, setContext } from "svelte";
import type { ImageViewerController } from "./controller.svelte.js";
import type { BandStretchManager } from "./bandstretch_manager.svelte.js";
import { encodePng16 } from "./png16.js";
import { toast } from "#lib/stores/toast.svelte.js";

export interface ParamValues {
  // Tone
  exposure: number;
  brightness: number;
  contrast: number;
  saturation: number;
  gamma: number;
  // Detail
  sharpen: number;
  denoise: number;
  // Bit depth / output
  bitDepth: number;
  dither: number;
  // Sigmoidal contrast
  sigmoidAmount: number;
  sigmoidMid: number;
  // Stretch
  auto: boolean;
  autoVisible: boolean;
  clipLo: number;
  clipHi: number;
  linked: boolean;
  blackR: number;
  whiteR: number;
  blackG: number;
  whiteG: number;
  blackB: number;
  whiteB: number;
  stretchMode: 0 | 1 | 2 | 3 | 4;
  midtone: number;
  curveStrength: number;
  // Histogram display range
  histLo: number;
  histHi: number;
  // Display invert & single-band color ramp
  invert: boolean;
  rampId: string;
}

export interface ExtentBounds {
  black: [number, number, number];
  white: [number, number, number];
}

export interface EnhancementParamsContext {
  readonly values: ParamValues;
  linkBands(): void;
  setBoth(which: "black" | "white", val: number): void;
  syncFromController(): void;
  resetAll(): void;
}

export interface EnhancementViewerContext {
  readonly ready: boolean;
  readonly deep: boolean;
  readonly sourceInfo: string;
  readonly extent: ExtentBounds | null;
  readonly regionExtent: ExtentBounds | null;
  readonly bs: BandStretchManager | null;
  readonly controller: ImageViewerController;
  exportPng(): Promise<void>;
}

const PARAMS_KEY = Symbol("enhancement-params");
const VIEWER_KEY = Symbol("enhancement-viewer");

export function createEnhancementContexts(controller: ImageViewerController): {
  params: EnhancementParamsContext;
  viewer: EnhancementViewerContext;
} {
  const initBs = controller.bandStretch;
  const b0 = initBs?.manualBounds[0] ?? { min: 0, max: 1 };
  const b1 = initBs?.manualBounds[1] ?? b0;
  const b2 = initBs?.manualBounds[2] ?? b0;

  const values = $state<ParamValues>({
    exposure: controller.enhancement.exposure,
    brightness: controller.enhancement.brightness,
    contrast: controller.enhancement.contrast,
    saturation: controller.enhancement.saturation,
    gamma: controller.enhancement.gamma,
    sharpen: initBs?.sharpen ?? 0,
    denoise: initBs?.denoise ?? 0,
    bitDepth: initBs?.bitDepth ?? 16,
    dither: initBs?.dither ?? 0,
    sigmoidAmount: initBs?.sigmoidAmount ?? 0,
    sigmoidMid: initBs?.sigmoidMid ?? 0.5,
    auto: initBs ? !initBs.locked : true,
    autoVisible: initBs?.autoVisible ?? true,
    clipLo: initBs ? Math.min(5, Math.max(0, initBs.lowPercentile)) : 2,
    clipHi: initBs ? Math.min(5, Math.max(0, 100 - initBs.highPercentile)) : 2,
    linked: initBs ? initBs.singleBand : true,
    blackR: b0.min,
    whiteR: b0.max,
    blackG: b1.min,
    whiteG: b1.max,
    blackB: b2.min,
    whiteB: b2.max,
    stretchMode: initBs?.curveMode ?? 0,
    midtone: initBs?.midtone ?? 0.5,
    curveStrength: initBs?.curveStrength ?? 5,
    histLo: initBs?.histLo ?? 0,
    histHi: initBs?.histHi ?? 1,
    invert: initBs?.invert ?? false,
    rampId: initBs?.rampId ?? "greys",
  });

  const params: EnhancementParamsContext = {
    values,
    linkBands() {
      values.blackG = values.blackR;
      values.blackB = values.blackR;
      values.whiteG = values.whiteR;
      values.whiteB = values.whiteR;
    },
    setBoth(which, val) {
      if (which === "black") {
        values.blackR = val;
        values.blackG = val;
        values.blackB = val;
      } else {
        values.whiteR = val;
        values.whiteG = val;
        values.whiteB = val;
      }
    },
    syncFromController() {
      const bs = controller.bandStretch;
      values.exposure = controller.enhancement.exposure;
      values.brightness = controller.enhancement.brightness;
      values.contrast = controller.enhancement.contrast;
      values.saturation = controller.enhancement.saturation;
      values.gamma = controller.enhancement.gamma;
      if (!bs) return;
      values.sharpen = bs.sharpen;
      values.denoise = bs.denoise;
      values.bitDepth = bs.bitDepth;
      values.dither = bs.dither;
      values.sigmoidAmount = bs.sigmoidAmount;
      values.sigmoidMid = bs.sigmoidMid;
      values.auto = !bs.locked;
      values.autoVisible = bs.autoVisible;
      values.clipLo = Math.min(5, Math.max(0, bs.lowPercentile));
      values.clipHi = Math.min(5, Math.max(0, 100 - bs.highPercentile));
      values.stretchMode = bs.curveMode;
      values.midtone = bs.midtone;
      values.curveStrength = bs.curveStrength;
      values.histLo = bs.histLo;
      values.histHi = bs.histHi;
      values.invert = bs.invert;
      values.rampId = bs.rampId;
      const mb0 = bs.manualBounds[0] ?? { min: 0, max: 1 };
      const mb1 = bs.manualBounds[1] ?? mb0;
      const mb2 = bs.manualBounds[2] ?? mb0;
      values.blackR = mb0.min;
      values.whiteR = mb0.max;
      values.blackG = mb1.min;
      values.whiteG = mb1.max;
      values.blackB = mb2.min;
      values.whiteB = mb2.max;
    },
    resetAll() {
      controller.resetEnhancement();
      params.syncFromController();
    },
  };

  let exporting = $state(false);

  const viewer: EnhancementViewerContext = {
    get ready() {
      const bs = controller.bandStretch;
      return Boolean(
        bs &&
        bs.activeBackend !== "pending" &&
        bs.fullImageSize[0] > 0 &&
        !exporting,
      );
    },
    get deep() {
      return Boolean(controller.bandStretch?.isDeepPath);
    },
    get sourceInfo() {
      const bs = controller.bandStretch;
      if (!bs) return "Initializing pipeline…";
      const backend =
        bs.activeBackend === "pending"
          ? "Initializing"
          : bs.activeBackend === "webgpu"
            ? "WebGPU"
            : "WebGL2";
      const prec = bs.hasFloat32 ? "F32" : "F16";
      const coord = bs.coordMode === "rpc_pixel" ? "RPC Pixel" : "Projected";
      const [fw, fh] = bs.fullImageSize;
      const dims = fw > 0 && fh > 0 ? ` · ${fw}×${fh}` : "";
      const state = bs.isLoadingImage
        ? " · Loading…"
        : bs.isComputing
          ? " · Stretching…"
          : "";
      return `${backend} · ${prec} · ${coord}${dims}${state}`;
    },
    get extent() {
      return controller.bandStretch?.imageExtentStats ?? null;
    },
    get regionExtent() {
      return controller.bandStretch?.regionExtentStats ?? null;
    },
    get bs() {
      return controller.bandStretch;
    },
    controller,
    async exportPng() {
      const bs = controller.bandStretch;
      if (!bs || exporting) return;
      exporting = true;
      try {
        const { width, height, data } = await bs.exportOutput();
        const blob = await encodePng16(width, height, data);
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `enhanced-${width}x${height}-16bit.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (e) {
        toast.error(
          e instanceof Error ? `Export failed: ${e.message}` : "Export failed",
        );
      } finally {
        exporting = false;
      }
    },
  };

  setContext(PARAMS_KEY, params);
  setContext(VIEWER_KEY, viewer);
  return { params, viewer };
}

export function getParams(): EnhancementParamsContext {
  return getContext<EnhancementParamsContext>(PARAMS_KEY);
}

export function getEnhancementViewer(): EnhancementViewerContext {
  return getContext<EnhancementViewerContext>(VIEWER_KEY);
}
