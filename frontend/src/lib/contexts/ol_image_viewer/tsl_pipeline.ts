/**
 * Multi-pass GPU image pipeline (Three.js WebGPURenderer + TSL, auto WebGL2 fallback)
 *
 *   source   ─► A: 5×5 bilateral denoise ─► RT_A (linear, Float32/HalfFloat)
 *   RT_A     ─► [convolution chain, ping-pong RT_P / RT_Q, one pass per filter] ─► RT_chain
 *   RT_chain ─► B: 3×3 unsharp mask ─► [optional SAR mag² & noise/σ₀ poly] ─► sRGB encode
 *                  ─► per-band stretch (or HistEq CDF LUT / SAR dB) ─► transfer curve
 *                  ─► linear exposure ─► brightness/contrast/saturation/gamma/sigmoid
 *                  ─► bit-depth quantise + interleaved-gradient dither ─► RT_B
 *   RT_B     ─► C: zoom/pan/rotate display quad (lazy resampling kernel) ─► canvas
 *   RT_B     ─► D: compute: 256×4 atomicAdd display histogram ─► storage buffer ─► CPU
 *   source   ─► E: compute: 4096×4 fine extent histogram (Region) ─► storage buffer ─► CPU
 *   RT_B/src ─► F: compute: single-pixel picker (adjusted + original) ─► CPU
 */
import * as THREE from "three/webgpu";
import {
  Fn,
  If,
  screenUV,
  vec2,
  vec3,
  vec4,
  float,
  uint,
  uvec2,
  uniform,
  texture,
  instancedArray,
  instanceIndex,
  atomicAdd,
  atomicStore,
  exp,
  log,
  sqrt,
  sin,
  cos,
  pow,
  max,
  min,
  mix,
  dot,
  step,
  clamp,
  select,
} from "three/tsl";
import type { Interpolation } from "./interpolation.js";
import {
  EMPTY_CONV_SNAPSHOT,
  effectiveWeights,
  type ConvSnapshot,
  type ConvStep,
} from "./convolution.js";
import type { RadiometricParams } from "#lib/utils/types.js";

export type RGB = [number, number, number];
export type GpuBackend = "webgpu" | "webgl2";

/**
 * High-bit-depth linear-light source: RGBA floats, row 0 = top.
 * When `isComplex` is true, channels R = real (I), G = imaginary (Q).
 */
export interface DeepImage {
  width: number;
  height: number;
  data: Float32Array;
  bitDepth: number;
  bandCount: number;
  isComplex?: boolean;
}

export type PipelineSource = ImageBitmap | DeepImage;

const isDeep = (s: PipelineSource): s is DeepImage => "data" in s;

/** Rectangle in image pixels (y down): x0,y0 inclusive, x1,y1 exclusive. */
export interface Region {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface PipelineParams {
  // Tone & enhancement
  exposure: number;
  brightness: number;
  contrast: number;
  saturation: number;
  gamma: number;
  sigmoidAmount: number;
  sigmoidMid: number;
  // Spatial filters
  sharpen: number;
  denoise: number;
  // Histogram display range
  histLo: number;
  histHi: number;
  // Per-band stretch bounds (normalized 0..1 for display-referred EO, or dB for SAR log mode)
  blackR: number;
  blackG: number;
  blackB: number;
  whiteR: number;
  whiteG: number;
  whiteB: number;
  // Stretch bounds mode: 0 = direct black/white, 1 = HistEq CDF LUT, 2 = SAR log dB
  boundsMode: 0 | 1 | 2;
  // Transfer curve mode: 0 = Linear, 1 = MTF, 2 = Log, 3 = Asinh, 4 = Sqrt
  curveMode: 0 | 1 | 2 | 3 | 4;
  curveStrength: number;
  midtone: number;
  // SAR / single-band flags
  singleBand: boolean;
  isComplex: boolean;
  useRadiometric: boolean;
  // Output quantization & dither
  bitDepth: number;
  dither: number;
  // Pixel inversion & single-band color ramp
  invert: boolean;
  useRamp: boolean;
}

export const DEFAULT_PIPELINE_PARAMS: PipelineParams = {
  exposure: 0,
  brightness: 0,
  contrast: 1,
  saturation: 1,
  gamma: 1,
  sigmoidAmount: 0,
  sigmoidMid: 0.5,
  sharpen: 0,
  denoise: 0,
  histLo: 0,
  histHi: 1,
  blackR: 0,
  blackG: 0,
  blackB: 0,
  whiteR: 1,
  whiteG: 1,
  whiteB: 1,
  boundsMode: 0,
  curveMode: 0,
  curveStrength: 5,
  midtone: 0.5,
  singleBand: false,
  isComplex: false,
  useRadiometric: false,
  bitDepth: 16,
  dither: 0,
  invert: false,
  useRamp: false,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TslNode = any;

interface ConvSlot {
  quad: THREE.QuadMesh;
  out: THREE.RenderTarget;
  weights: TslNode[];
  bias: TslNode;
  amount: TslNode;
}

export const EBINS = 4096;
export const BINS = 256;
export const LUT_SIZE = 1024;
export const CHANNELS = 4; // R, G, B, luma

const LUMA: [number, number, number] = [0.2126, 0.7152, 0.0722];
const LN10 = Math.LN10;

// Background matching viewer well (dark slate)
const BG_COLOR: [number, number, number] = [34 / 255, 37 / 255, 42 / 255];

/** Detect software WebGL (SwiftShader/llvmpipe/WARP) strictly for cost/pacing. */
export const isSoftwareGl = (() => {
  if (typeof document === "undefined") return false;
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return true;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
})();

function packPolyRow(
  poly: number[][] | undefined,
  rowIndex: number,
): THREE.Vector3 {
  const row = poly?.[rowIndex];
  return new THREE.Vector3(row?.[0] ?? 0, row?.[1] ?? 0, row?.[2] ?? 0);
}

function createIdentityLutTexture(): THREE.DataTexture {
  const data = new Uint8Array(LUT_SIZE * 4);
  for (let i = 0; i < LUT_SIZE; i++) {
    const v = Math.round((i / (LUT_SIZE - 1)) * 255);
    const o = i * 4;
    data[o] = v;
    data[o + 1] = v;
    data[o + 2] = v;
    data[o + 3] = 255;
  }
  const tex = new THREE.DataTexture(
    data,
    LUT_SIZE,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export const RAMP_LUT_SIZE = 256;

function createIdentityRampTexture(): THREE.DataTexture {
  const data = new Uint8Array(RAMP_LUT_SIZE * 4);
  for (let i = 0; i < RAMP_LUT_SIZE; i++) {
    const v = Math.round((i / (RAMP_LUT_SIZE - 1)) * 255);
    const o = i * 4;
    data[o] = v;
    data[o + 1] = v;
    data[o + 2] = v;
    data[o + 3] = 255;
  }
  const tex = new THREE.DataTexture(
    data,
    RAMP_LUT_SIZE,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export interface PipelineOptions {
  onDeviceLost?: (backend: GpuBackend, reason: string) => void;
}

export class TslPipeline {
  renderer!: THREE.WebGPURenderer;
  backend: GpuBackend = "webgl2";
  hasFloat32 = false;
  hasCompute = false;

  private readonly onDeviceLost?: (backend: GpuBackend, reason: string) => void;

  // Parameter uniforms — mutated in place without rebuilding shaders
  private u = {
    exposure: uniform(0),
    brightness: uniform(0),
    contrast: uniform(1),
    saturation: uniform(1),
    gamma: uniform(1),
    sigmoidAmount: uniform(0),
    sigmoidMid: uniform(0.5),
    sharpen: uniform(0),
    denoise: uniform(0),
    histLo: uniform(0),
    histHi: uniform(1),
    blackR: uniform(0),
    blackG: uniform(0),
    blackB: uniform(0),
    whiteR: uniform(1),
    whiteG: uniform(1),
    whiteB: uniform(1),
    boundsMode: uniform(0),
    curveMode: uniform(0),
    curveStrength: uniform(5),
    midtone: uniform(0.5),
    singleBand: uniform(0),
    isComplex: uniform(0),
    useRadiometric: uniform(0),
    bitDepth: uniform(16),
    dither: uniform(0),
    invert: uniform(0),
    useRamp: uniform(0),
    // SAR radiometric polynomial rows (noise & sigma0, up to 3×3 coefs)
    noise0: uniform(new THREE.Vector3(0, 0, 0)),
    noise1: uniform(new THREE.Vector3(0, 0, 0)),
    noise2: uniform(new THREE.Vector3(0, 0, 0)),
    sigma0: uniform(new THREE.Vector3(1, 0, 0)),
    sigma1: uniform(new THREE.Vector3(0, 0, 0)),
    sigma2: uniform(new THREE.Vector3(0, 0, 0)),
    // Mapping from loaded texture rows back to full GeoTIFF line indices
    rowOffset: uniform(0),
    rowSpan: uniform(1),
  };

  // View (zoom / pan / rotate) uniforms
  private v = {
    zoomX: uniform(1),
    zoomY: uniform(1),
    cx: uniform(0),
    cy: uniform(0),
    vw: uniform(1),
    vh: uniform(1),
    rotation: uniform(0),
  };

  private src?: THREE.Texture;
  private lutTex: THREE.DataTexture = createIdentityLutTexture();
  private rampTex: THREE.DataTexture = createIdentityRampTexture();
  private rampLutCpu: Uint8Array | null = null;
  private rtA?: THREE.RenderTarget;
  private rtB?: THREE.RenderTarget;
  private rtP?: THREE.RenderTarget;
  private rtQ?: THREE.RenderTarget;

  private convSnap: ConvSnapshot = EMPTY_CONV_SNAPSHOT;
  private convKey = "";
  private convSteps: ConvSlot[] = [];
  private convOut?: THREE.RenderTarget;
  private tonalQuads = new Map<THREE.RenderTarget, THREE.QuadMesh>();
  private makeRT?: () => THREE.RenderTarget;
  private makeTonal?: (input: THREE.RenderTarget) => THREE.QuadMesh;
  private makeConv?: (
    input: THREE.RenderTarget,
    out: THREE.RenderTarget,
    step: ConvStep,
  ) => ConvSlot;
  private quads: THREE.QuadMesh[] = [];
  private passthroughQuad?: THREE.QuadMesh;
  private interp: Interpolation = "bilinear";
  private displayQuads = new Map<Interpolation, THREE.QuadMesh>();
  private makeDisplay?: (mode: Interpolation) => THREE.QuadMesh;

  // Compute resources (WebGPU backend only)
  private histNode?: TslNode;
  private clearPass?: unknown;
  private accumPass?: unknown;

  private pick = { x: uniform(0), y: uniform(0) };
  private pickPass?: unknown;
  private pickOut?: TslNode;

  private extentNode?: TslNode;
  private extentClear?: unknown;
  private extentAccum?: unknown;
  private region = {
    x0: uniform(0, "uint"),
    y0: uniform(0, "uint"),
    w: uniform(1, "uint"),
    count: uniform(1, "uint"),
  };

  // CPU mirror of source data for WebGL2 fallback histogram & pixel pick
  private cpuSource?: DeepImage;
  private imgW = 0;
  private imgH = 0;
  private deepPath = false;
  private initialized = false;
  private disposed = false;
  private contextLostHandler?: (e: Event) => void;

  constructor(options: PipelineOptions = {}) {
    this.onDeviceLost = options.onDeviceLost;
  }

  get isInitialized() {
    return this.initialized;
  }

  get isDeepPath() {
    return this.deepPath;
  }

  get imageSize(): [number, number] {
    return [this.imgW, this.imgH];
  }

  async init(canvas: HTMLCanvasElement) {
    if (this.initialized) return;

    this.renderer = new THREE.WebGPURenderer({
      canvas,
      antialias: !isSoftwareGl,
      alpha: true,
    });
    await this.renderer.init();

    const backendAny = this.renderer.backend as {
      isWebGPUBackend?: boolean;
      device?: GPUDevice;
    };
    const isWebGPU = Boolean(backendAny?.isWebGPUBackend && backendAny?.device);
    this.backend = isWebGPU ? "webgpu" : "webgl2";
    this.hasCompute = isWebGPU;
    this.hasFloat32 = isWebGPU
      ? Boolean(backendAny.device?.features?.has("float32-filterable"))
      : false;

    // RT_B already stores sRGB-encoded values — prevent double encoding.
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setPixelRatio(
      isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );
    this.renderer.setClearColor(new THREE.Color(0x000000), 0);

    // Device / context loss listeners
    if (isWebGPU && backendAny.device?.lost) {
      backendAny.device.lost.then((info) => {
        if (!this.disposed && info.reason === "unknown") {
          this.onDeviceLost?.("webgpu", info.message || "WebGPU device lost");
        }
      });
    } else {
      this.contextLostHandler = (e: Event) => {
        e.preventDefault();
        if (!this.disposed) {
          this.onDeviceLost?.("webgl2", "WebGL2 context lost");
        }
      };
      canvas.addEventListener("webglcontextlost", this.contextLostHandler);
    }

    this.initialized = true;
  }

  resize(cssW: number, cssH: number) {
    if (!this.initialized || cssW <= 0 || cssH <= 0) return;
    this.renderer.setSize(cssW, cssH, false);
    this.v.vw.value = cssW;
    this.v.vh.value = cssH;
  }

  setParams(p: PipelineParams) {
    this.u.exposure.value = p.exposure;
    this.u.brightness.value = p.brightness;
    this.u.contrast.value = p.contrast;
    this.u.saturation.value = p.saturation;
    this.u.gamma.value = p.gamma;
    this.u.sigmoidAmount.value = p.sigmoidAmount;
    this.u.sigmoidMid.value = p.sigmoidMid;
    this.u.sharpen.value = p.sharpen;
    this.u.denoise.value = p.denoise;
    this.u.histLo.value = p.histLo;
    this.u.histHi.value = p.histHi;
    this.u.blackR.value = p.blackR;
    this.u.blackG.value = p.blackG;
    this.u.blackB.value = p.blackB;
    this.u.whiteR.value = p.whiteR;
    this.u.whiteG.value = p.whiteG;
    this.u.whiteB.value = p.whiteB;
    this.u.boundsMode.value = p.boundsMode;
    this.u.curveMode.value = p.curveMode;
    this.u.curveStrength.value = p.curveStrength;
    this.u.midtone.value = p.midtone;
    this.u.singleBand.value = p.singleBand ? 1 : 0;
    this.u.isComplex.value = p.isComplex ? 1 : 0;
    this.u.useRadiometric.value = p.useRadiometric ? 1 : 0;
    this.u.bitDepth.value = p.bitDepth;
    this.u.dither.value = p.dither;
    this.u.invert.value = p.invert ? 1 : 0;
    this.u.useRamp.value = p.useRamp ? 1 : 0;
  }

  setRadiometricParams(params: RadiometricParams | null | undefined) {
    const noisePoly = params?.noise?.poly;
    const sigmaPoly = params?.sigma0;
    this.u.noise0.value.copy(packPolyRow(noisePoly, 0));
    this.u.noise1.value.copy(packPolyRow(noisePoly, 1));
    this.u.noise2.value.copy(packPolyRow(noisePoly, 2));
    this.u.sigma0.value.copy(
      sigmaPoly?.length
        ? packPolyRow(sigmaPoly, 0)
        : new THREE.Vector3(1, 0, 0),
    );
    this.u.sigma1.value.copy(packPolyRow(sigmaPoly, 1));
    this.u.sigma2.value.copy(packPolyRow(sigmaPoly, 2));
  }

  /** Upload a 1024-entry RGBA CDF equalization LUT texture (values 0..255 per channel). */
  setCdfLut(lutRgba: Uint8Array) {
    const expected = LUT_SIZE * 4;
    if (lutRgba.length !== expected) return;
    (this.lutTex.image.data as Uint8Array).set(lutRgba);
    this.lutTex.needsUpdate = true;
  }

  /** Upload a 256-entry RGBA sRGB color ramp LUT texture for single-band imagery. */
  setRampLut(lutRgba: Uint8Array) {
    const expected = RAMP_LUT_SIZE * 4;
    if (lutRgba.length !== expected) return;
    (this.rampTex.image.data as Uint8Array).set(lutRgba);
    this.rampTex.needsUpdate = true;
    this.rampLutCpu = lutRgba;
  }

  setRowMapping(rowOffset: number, rowSpan: number) {
    this.u.rowOffset.value = rowOffset;
    this.u.rowSpan.value = Math.max(rowSpan, 1);
  }

  setView(cx: number, cy: number, zoomX: number, zoomY = zoomX, rotation = 0) {
    this.v.cx.value = cx;
    this.v.cy.value = cy;
    this.v.zoomX.value = zoomX;
    this.v.zoomY.value = zoomY;
    this.v.rotation.value = rotation;
  }

  setInterpolation(mode: Interpolation) {
    this.interp = mode;
  }

  private displayQuad(): THREE.QuadMesh | undefined {
    let q = this.displayQuads.get(this.interp);
    if (!q && this.makeDisplay) {
      q = this.makeDisplay(this.interp);
      this.displayQuads.set(this.interp, q);
    }
    return q;
  }

  /** Cheap redraw for pan/zoom/rotate: runs Pass C only. */
  drawView() {
    if (!this.initialized) return;
    const q = this.displayQuad();
    if (!q) return;
    this.renderer.setRenderTarget(null);
    q.render(this.renderer);
  }

  /** Run Pass A (denoise or 1-tap passthrough) → Conv chain → Pass B (tonal) → Pass C (display). */
  renderSync(stage: "all" | "conv" | "tonal" | "display" = "all") {
    if (!this.initialized || !this.rtA || !this.rtB) return;
    const r = this.renderer;

    if (stage === "all") {
      r.setRenderTarget(this.rtA);
      const passA =
        this.u.denoise.value <= 1e-4 && this.passthroughQuad
          ? this.passthroughQuad
          : this.quads[0];
      passA?.render(r);
    }
    if (stage === "all" || stage === "conv") {
      for (const slot of this.convSteps) {
        r.setRenderTarget(slot.out);
        slot.quad.render(r);
      }
    }
    if (stage === "all" || stage === "conv" || stage === "tonal") {
      r.setRenderTarget(this.rtB);
      this.tonalQuad().render(r);
    }
    r.setRenderTarget(null);
    this.displayQuad()?.render(r);
  }

  /** Compute Pass D display histogram (256 × 4 bins) without re-rendering Pass C. */
  async computeDisplayHistogram(): Promise<Uint32Array> {
    if (!this.rtB) return new Uint32Array(BINS * CHANNELS);

    if (this.hasCompute && this.clearPass && this.accumPass && this.histNode) {
      const histNode = this.histNode;
      await this.renderer.computeAsync([
        this.clearPass as THREE.ComputeNode,
        this.accumPass as THREE.ComputeNode,
      ]);
      const buf = await this.renderer.getArrayBufferAsync(
        (histNode as unknown as { value: THREE.BufferAttribute }).value,
      );
      return new Uint32Array(buf.slice(0));
    }

    // WebGL2 fallback: fast strided subsample from CPU mirror (avoids GPU→CPU stall)
    return this.computeDisplayHistogramFallback();
  }

  /** Full render + Pass D display histogram readback (256 × 4 bins). */
  async render(
    stage: "all" | "conv" | "tonal" | "display" = "all",
  ): Promise<Uint32Array> {
    if (!this.rtA || !this.rtB) return new Uint32Array(BINS * CHANNELS);
    this.renderSync(stage);
    return this.computeDisplayHistogram();
  }

  private computeDisplayHistogramFallback(): Uint32Array {
    const out = new Uint32Array(BINS * CHANNELS);
    const src = this.cpuSource;
    if (!src || !this.imgW || !this.imgH) return out;

    const data = src.data;
    const total = this.imgW * this.imgH;
    const stride = Math.max(1, Math.floor(total / 65536));
    const lo = this.u.histLo.value;
    const range = Math.max(this.u.histHi.value - lo, 1e-6);
    const invRange = BINS / range;
    const isComplex = this.u.isComplex.value > 0.5;
    const singleBand = this.u.singleBand.value > 0.5;
    const bR = this.u.blackR.value;
    const bG = this.u.blackG.value;
    const bB = this.u.blackB.value;
    const wR = Math.max(this.u.whiteR.value - bR, 1e-4);
    const wG = Math.max(this.u.whiteG.value - bG, 1e-4);
    const wB = Math.max(this.u.whiteB.value - bB, 1e-4);
    const invGamma = 1 / Math.max(this.u.gamma.value, 0.01);
    const boundsMode = this.u.boundsMode.value;
    const expGain = Math.pow(2, this.u.exposure.value);
    const bright = this.u.brightness.value;
    const contrast = this.u.contrast.value;
    const doInvert = this.u.invert.value > 0.5;
    const doRamp =
      singleBand && this.u.useRamp.value > 0.5 && this.rampLutCpu !== null;
    const rampCpu = this.rampLutCpu;

    const toDisplay = (lin: number, blk: number, span: number) => {
      const clampedLin = lin > 0 ? lin : 0;
      const enc =
        clampedLin <= 0.0031308
          ? clampedLin * 12.92
          : 1.055 * Math.pow(clampedLin, 1 / 2.4) - 0.055;
      let t = (enc - blk) / span;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      if (expGain !== 1) {
        const dec =
          t <= 0.04045 ? t / 12.92 : Math.pow((t + 0.055) / 1.055, 2.4);
        const sc = dec * expGain;
        t =
          sc <= 0.0031308 ? sc * 12.92 : 1.055 * Math.pow(sc, 1 / 2.4) - 0.055;
      }
      t = (t + bright - 0.5) * contrast + 0.5;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      return invGamma === 1 ? t : Math.pow(t, invGamma);
    };

    const bump = (val: number, chOffset: number) => {
      const pos = (val - lo) * invRange;
      if (pos >= 0 && pos <= BINS) {
        const bin = pos >= BINS ? BINS - 1 : pos | 0;
        out[chOffset + bin]++;
      }
    };

    for (let i = 0; i < total; i += stride) {
      const o = i * 4;
      let r: number;
      let g: number;
      let b: number;

      if (isComplex) {
        const re = data[o];
        const im = data[o + 1];
        const mag2 = re * re + im * im;
        let v: number;
        if (boundsMode === 2) {
          const db = 10 * Math.log10(Math.max(mag2, 1e-10));
          v = Math.max(0, Math.min(1, (db - bR) / wR));
          v = (v + bright - 0.5) * contrast + 0.5;
          v = v < 0 ? 0 : v > 1 ? 1 : v;
          if (invGamma !== 1) v = Math.pow(v, invGamma);
        } else {
          v = toDisplay(Math.sqrt(mag2), bR, wR);
        }
        r = g = b = v;
      } else if (singleBand) {
        const v = toDisplay(data[o], bR, wR);
        r = g = b = v;
      } else {
        r = toDisplay(data[o], bR, wR);
        g = toDisplay(data[o + 1], bG, wG);
        b = toDisplay(data[o + 2], bB, wB);
      }

      if (doInvert) {
        r = 1 - r;
        g = 1 - g;
        b = 1 - b;
      }
      if (doRamp && rampCpu) {
        const idx = Math.min(255, Math.max(0, Math.round(r * 255))) * 4;
        r = rampCpu[idx] / 255;
        g = rampCpu[idx + 1] / 255;
        b = rampCpu[idx + 2] / 255;
      }

      const luma = r * LUMA[0] + g * LUMA[1] + b * LUMA[2];
      bump(r, 0);
      bump(g, BINS);
      bump(b, BINS * 2);
      bump(luma, BINS * 3);
    }

    return out;
  }

  /**
   * Fast-path texture upload when a new tile window matches the active GPU texture
   * dimensions. Avoids destroying/rebuilding shaders, RenderTargets, and compute passes.
   */
  updateImageData(source: DeepImage): boolean {
    if (
      !this.initialized ||
      !(this.src instanceof THREE.DataTexture) ||
      !this.rtA ||
      !this.rtB ||
      source.width !== this.imgW ||
      source.height !== this.imgH
    ) {
      return false;
    }

    const dst = this.src.image.data as Float32Array;
    if (dst !== source.data) {
      if (dst.length !== source.data.length) return false;
      dst.set(source.data);
    }
    this.src.needsUpdate = true;
    this.cpuSource = source;
    this.u.singleBand.value =
      source.bandCount === 1 || source.isComplex ? 1 : 0;
    this.u.isComplex.value = source.isComplex ? 1 : 0;
    return true;
  }

  /** (Re)build all GPU resources for a new image source. */
  setImage(source: PipelineSource) {
    this.disposeImage();
    const deep = isDeep(source);
    const useFloat32 = deep && this.hasFloat32;
    this.deepPath = useFloat32;
    this.cpuSource = deep ? source : undefined;

    const w = source.width;
    const h = source.height;
    this.imgW = w;
    this.imgH = h;
    const u = this.u;

    let src: THREE.Texture;
    if (isDeep(source)) {
      src = new THREE.DataTexture(
        source.data,
        w,
        h,
        THREE.RGBAFormat,
        THREE.FloatType,
      );
      src.colorSpace = THREE.NoColorSpace;
      this.u.singleBand.value =
        source.bandCount === 1 || source.isComplex ? 1 : 0;
      this.u.isComplex.value = source.isComplex ? 1 : 0;
    } else {
      src = new THREE.Texture(source as unknown as HTMLImageElement);
      src.colorSpace = THREE.SRGBColorSpace;
    }
    src.minFilter = src.magFilter =
      isDeep(source) && !this.hasFloat32
        ? THREE.NearestFilter
        : THREE.LinearFilter;
    src.wrapS = THREE.ClampToEdgeWrapping;
    src.wrapT = THREE.ClampToEdgeWrapping;
    src.flipY = false;
    src.generateMipmaps = false;
    src.needsUpdate = true;
    this.src = src;

    const rtType = useFloat32 ? THREE.FloatType : THREE.HalfFloatType;
    const quantiseBelow = useFloat32 ? 16.5 : 15.5;
    const makeRT = () =>
      new THREE.RenderTarget(w, h, {
        type: rtType,
        format: THREE.RGBAFormat,
        depthBuffer: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      });

    const rtA = (this.rtA = makeRT());
    const rtB = (this.rtB = makeRT());
    this.makeRT = makeRT;
    const texel = vec2(1 / w, 1 / h);
    const lutTex = this.lutTex;
    const rampTex = this.rampTex;

    // Colour & transfer helpers
    const srgbEncode = (x: TslNode): TslNode => {
      const xc = max(x, float(0));
      const hi = pow(max(xc, float(0.0031308)), float(1 / 2.4))
        .mul(1.055)
        .sub(0.055);
      return mix(hi, xc.mul(12.92), step(xc, float(0.0031308)));
    };
    const srgbDecode = (x: TslNode): TslNode => {
      const xc = max(x, float(0));
      const hi = pow(xc.add(0.055).div(1.055), float(2.4));
      return mix(hi, xc.div(12.92), step(xc, float(0.04045)));
    };
    const sigmoid = (x: TslNode): TslNode =>
      float(1).div(float(1).add(exp(x.negate())));
    const evalPoly = (coefs: TslNode, x: TslNode): TslNode =>
      coefs.x.add(coefs.y.mul(x)).add(coefs.z.mul(x).mul(x));

    // Pass A: 5×5 bilateral denoise
    // In Three.js r187 WebGPURenderer, BOTH WGSL (isFlipY=false) and GLSL (isFlipY=true)
    // normalize `screenUV` and `texture(rt.texture, uv)` to y-down (0 = top, 1 = bottom).
    // With `src.flipY = false`, DataTexture row 0 (top) is also at v = 0, so every pass
    // shares a single consistent y-down coordinate system with zero vertical flips.
    const denoise = Fn(() => {
      const c = screenUV;
      const center = texture(src, c).rgb.toVar();
      const sigma = u.denoise.mul(0.25).add(0.03);
      const twoSigma2 = sigma.mul(sigma).mul(2);
      const acc = vec3(0).toVar();
      const wsum = float(0).toVar();
      for (let j = -2; j <= 2; j++) {
        for (let i = -2; i <= 2; i++) {
          const s = texture(src, c.add(vec2(i, j).mul(texel))).rgb;
          const d = s.sub(center);
          const wRange = exp(dot(d, d).div(twoSigma2).negate());
          const wSpace = Math.exp(-(i * i + j * j) / (2 * 1.5 * 1.5));
          const wgt = wRange.mul(wSpace);
          acc.addAssign(s.mul(wgt));
          wsum.addAssign(wgt);
        }
      }
      const denoised = acc.div(max(wsum, 1e-6));
      return vec4(mix(center, denoised, u.denoise), 1);
    });

    // Pass B: unsharp mask, optional SAR radiometric / complex magnitude,
    // stretch (linear / HistEq LUT / SAR log dB), curve family, tone chain, quantization & dither
    const buildTonal = (input: THREE.RenderTarget) =>
      Fn(() => {
        // texture(rt.texture, screenUV) is a 1:1 identity on both WebGPU and WebGL2.
        const c = screenUV;
        const tap = (dx: number, dy: number) =>
          texture(input.texture, c.add(vec2(dx, dy).mul(texel))).rgb;

        // 3×3 Gaussian unsharp mask in linear light
        const kern = [
          [1, 2, 1],
          [2, 4, 2],
          [1, 2, 1],
        ];
        const blur = vec3(0).toVar();
        for (let j = 0; j < 3; j++) {
          for (let i = 0; i < 3; i++) {
            blur.addAssign(tap(i - 1, j - 1).mul(kern[j][i] / 16));
          }
        }
        const center = tap(0, 0);
        const sharpened = center.add(center.sub(blur).mul(u.sharpen));

        // Optional complex SAR magnitude & row-based noise/sigma0 radiometric calibration.
        // rtA/rtB store top-of-image at v=0 (y-down), so full-image line index is rowOffset + c.y * rowSpan.
        const row = u.rowOffset.add(c.y.mul(u.rowSpan));
        const noiseVal = evalPoly(u.noise0, row)
          .add(evalPoly(u.noise1, row))
          .add(evalPoly(u.noise2, row));
        const sigmaVal = evalPoly(u.sigma0, row)
          .add(evalPoly(u.sigma1, row))
          .add(evalPoly(u.sigma2, row));

        const re = sharpened.r;
        const im = sharpened.g;
        const rawMag2 = re.mul(re).add(im.mul(im));
        const baseIntensity = select(
          u.isComplex.greaterThan(0.5),
          rawMag2,
          sharpened.r,
        );
        const calIntensity = max(
          baseIntensity.sub(noiseVal.mul(u.useRadiometric)),
          float(1e-6),
        ).mul(
          select(
            u.useRadiometric.greaterThan(0.5),
            max(sigmaVal, float(1e-10)),
            float(1),
          ),
        );
        const powerDb = float(10).mul(
          log(max(calIntensity, float(1e-10))).div(float(LN10)),
        );

        // Complex amplitude mapped for linear display when not in SAR dB mode
        const complexLinAmp = sqrt(max(rawMag2, float(0)));
        const eoOrAmp = select(
          u.isComplex.greaterThan(0.5),
          vec3(complexLinAmp),
          select(u.singleBand.greaterThan(0.5), vec3(sharpened.r), sharpened),
        );

        // Display-referred base value
        const encoded = srgbEncode(eoOrAmp);

        // Per-band black/white stretch
        const black = vec3(u.blackR, u.blackG, u.blackB);
        const white = vec3(u.whiteR, u.whiteG, u.whiteB);
        const span = max(white.sub(black), float(0.0001));
        const tLinear: TslNode = clamp(encoded.sub(black).div(span), 0, 1);

        // SAR log dB stretch (reuses blackR / whiteR as minDb / maxDb)
        const sarRange = max(u.whiteR.sub(u.blackR), float(0.0001));
        const tSar = vec3(clamp(powerDb.sub(u.blackR).div(sarRange), 0, 1));

        // GPU Histogram Equalization CDF LUT lookup (1024 entries per channel)
        const lutR = texture(
          lutTex,
          vec2(clamp(tLinear.r, 0, 1), float(0.5)),
        ).r;
        const lutG = texture(
          lutTex,
          vec2(clamp(tLinear.g, 0, 1), float(0.5)),
        ).g;
        const lutB = texture(
          lutTex,
          vec2(clamp(tLinear.b, 0, 1), float(0.5)),
        ).b;
        const tHistEq = select(
          u.singleBand.greaterThan(0.5),
          vec3(lutR),
          vec3(lutR, lutG, lutB),
        );

        const isBounds = (idx: number) =>
          step(float(idx - 0.5), u.boundsMode).mul(
            step(u.boundsMode, float(idx + 0.5)),
          );
        const t = tLinear
          .mul(isBounds(0))
          .add(tHistEq.mul(isBounds(1)))
          .add(tSar.mul(isBounds(2)));

        // Non-linear transfer curve family (branchless 0/1 masks)
        const strength = max(u.curveStrength, float(0.01));
        const mid = clamp(u.midtone, float(0.001), float(0.999));
        const mtf = mid.sub(1).mul(t).div(mid.mul(2).sub(1).mul(t).sub(mid));
        const logC = log(float(1).add(strength.mul(t))).div(
          log(float(1).add(strength)),
        );
        const asinhOf = (x: TslNode): TslNode =>
          log(x.add(sqrt(x.mul(x).add(1))));
        const asinhC = asinhOf(strength.mul(t)).div(asinhOf(strength));

        const isCurve = (i: number) =>
          step(float(i - 0.5), u.curveMode).mul(
            step(u.curveMode, float(i + 0.5)),
          );
        const curved = t
          .mul(isCurve(0))
          .add(clamp(mtf, 0, 1).mul(isCurve(1)))
          .add(logC.mul(isCurve(2)))
          .add(asinhC.mul(isCurve(3)))
          .add(sqrt(max(t, float(0))).mul(isCurve(4)));

        // Exposure in linear light (decode → scale by 2^exposure → encode)
        const vExp = srgbEncode(
          srgbDecode(curved).mul(pow(float(2), u.exposure)),
        );

        // Brightness & contrast
        const vBC = vExp.add(u.brightness).sub(0.5).mul(u.contrast).add(0.5);

        // Saturation (Rec.709 luma; skip on single-band grayscale)
        const lum = dot(vBC, vec3(LUMA[0], LUMA[1], LUMA[2]));
        const vSat: TslNode = select(
          u.singleBand.greaterThan(0.5),
          vBC,
          mix(vec3(lum), vBC, u.saturation),
        );

        // Gamma
        const vGamma = pow(
          max(vSat, float(0)),
          float(1).div(max(u.gamma, float(0.01))),
        );

        // ImageMagick sigmoidal contrast; identity when sigmoidAmount ~ 0
        const amount = max(u.sigmoidAmount, float(0.01));
        const sMid = u.sigmoidMid;
        const sLo = sigmoid(amount.mul(sMid).negate());
        const sHi = sigmoid(amount.mul(float(1).sub(sMid)));
        const sig = sigmoid(amount.mul(vGamma.sub(sMid)))
          .sub(sLo)
          .div(max(sHi.sub(sLo), float(1e-6)));
        const vSig = mix(vGamma, sig, step(float(0.01), u.sigmoidAmount));

        // Invert & single-band colour ramp lookup
        const vClamped = clamp(vSig, 0, 1);
        const vInverted = mix(vClamped, float(1).sub(vClamped), u.invert);
        const rampCol = texture(rampTex, vec2(vInverted.r, float(0.5))).rgb;
        const vMapped: TslNode = select(
          u.singleBand.greaterThan(0.5).and(u.useRamp.greaterThan(0.5)),
          rampCol,
          vInverted,
        );

        // Bit-depth quantization + image-anchored interleaved-gradient dither
        const levels = max(pow(float(2), u.bitDepth).sub(1), float(1));
        const px = screenUV.mul(vec2(w, h)).floor();
        const noise = dot(px, vec2(0.06711056, 0.00583715))
          .fract()
          .mul(52.9829189)
          .fract();
        const jitter = noise.sub(0.5).mul(u.dither);
        const quantised = clamp(
          vMapped.mul(levels).add(0.5).add(jitter).floor().div(levels),
          0,
          1,
        );
        const vOut: TslNode = mix(
          vMapped,
          quantised,
          step(u.bitDepth, float(quantiseBelow)),
        );

        return vec4(vOut, 1);
      });

    // Pass C: zoom/pan/rotate display pass with lazy separable resampling kernels
    const BG = vec3(BG_COLOR[0], BG_COLOR[1], BG_COLOR[2]);

    // rtB stores top-of-image at v=0 (y-down), matching image pixel py (0 = top).
    const texelAt = (px: TslNode, py: TslNode): TslNode =>
      texture(rtB.texture, vec2(px.add(0.5).div(w), py.add(0.5).div(h))).rgb;

    // Mitchell-Netravali family (B, C):
    //   (0, 0.5)   = Catmull-Rom
    //   (1/3, 1/3) = Mitchell
    //   (1, 0)     = Cubic B-Spline
    const bcKernel =
      (B: number, C: number) =>
      (x: TslNode): TslNode => {
        const ax = x.abs();
        const ax2 = ax.mul(ax);
        const ax3 = ax2.mul(ax);
        const near = ax3
          .mul((12 - 9 * B - 6 * C) / 6)
          .add(ax2.mul((-18 + 12 * B + 6 * C) / 6))
          .add((6 - 2 * B) / 6);
        const far = ax3
          .mul((-B - 6 * C) / 6)
          .add(ax2.mul((6 * B + 30 * C) / 6))
          .add(ax.mul((-12 * B - 48 * C) / 6))
          .add((8 * B + 24 * C) / 6);
        return mix(far.mul(step(ax, float(2))), near, step(ax, float(1)));
      };

    const lanczosKernel =
      (a: number) =>
      (x: TslNode): TslNode => {
        const ax = x.abs();
        const px = ax.mul(Math.PI);
        const safe = max(px, float(1e-5));
        const val = sin(px)
          .mul(sin(px.div(a)))
          .mul(a)
          .div(safe.mul(safe));
        return mix(val, float(1), step(ax, float(1e-4))).mul(
          step(ax, float(a)),
        );
      };

    const separable = (
      ix: TslNode,
      iy: TslNode,
      offsets: number[],
      kernel: (x: TslNode) => TslNode,
    ): TslNode => {
      const pos = vec2(ix.sub(0.5), iy.sub(0.5));
      const base = pos.floor();
      const f = pos.sub(base);
      const norm = (t: TslNode): TslNode[] => {
        const raw = offsets.map((k) => kernel(t.sub(k)));
        const sum = raw.reduce((a, b) => a.add(b));
        const safeSum = max(sum.abs(), float(1e-6)).mul(
          select(sum.lessThan(0), float(-1), float(1)),
        );
        return raw.map((wgt) => wgt.div(safeSum));
      };
      const wx = norm(f.x);
      const wy = norm(f.y);
      const acc = vec3(0).toVar();
      offsets.forEach((oy, j) => {
        offsets.forEach((ox, i) => {
          acc.addAssign(
            texelAt(base.x.add(ox), base.y.add(oy)).mul(wx[i].mul(wy[j])),
          );
        });
      });
      return clamp(acc, 0, 1);
    };

    const CUBIC = [-1, 0, 1, 2];
    const LANCZOS3 = [-2, -1, 0, 1, 2, 3];
    const resample = (
      mode: Interpolation,
      ix: TslNode,
      iy: TslNode,
    ): TslNode => {
      switch (mode) {
        case "nearest":
          return texelAt(ix.floor(), iy.floor());
        case "catmull-rom":
          return separable(ix, iy, CUBIC, bcKernel(0, 0.5));
        case "mitchell":
          return separable(ix, iy, CUBIC, bcKernel(1 / 3, 1 / 3));
        case "bspline":
          return separable(ix, iy, CUBIC, bcKernel(1, 0));
        case "lanczos2":
          return separable(ix, iy, CUBIC, lanczosKernel(2));
        case "lanczos3":
          return separable(ix, iy, LANCZOS3, lanczosKernel(3));
        case "bilinear":
        default:
          return texture(rtB.texture, vec2(ix.div(w), iy.div(h))).rgb;
      }
    };

    const buildDisplay = (mode: Interpolation) =>
      Fn(() => {
        const view = this.v;
        // screenUV is (0,0) top-left → (1,1) bottom-right on both WebGPU and WebGL2.
        // Convert to CSS px relative to viewport center with y-down (top negative, bottom positive).
        const dx = screenUV.x.sub(0.5).mul(view.vw);
        const dy = screenUV.y.sub(0.5).mul(view.vh);
        // Rotate inversely around viewport center to sync with OpenLayers View rotation
        const cosR = cos(view.rotation.negate());
        const sinR = sin(view.rotation.negate());
        const rdx = dx.mul(cosR).sub(dy.mul(sinR));
        const rdy = dx.mul(sinR).add(dy.mul(cosR));
        // Image texel position (y-down: 0 = top, h = bottom), with independent X/Y scale
        const ix = view.cx.add(rdx.div(max(view.zoomX, float(1e-6))));
        const iy = view.cy.add(rdy.div(max(view.zoomY, float(1e-6))));
        const col = resample(mode, ix, iy);
        const inside = step(float(0), ix)
          .mul(step(ix, float(w)))
          .mul(step(float(0), iy))
          .mul(step(iy, float(h)));
        return vec4(mix(BG, col, inside), inside);
      });

    this.makeDisplay = (mode) => {
      const mat = new THREE.NodeMaterial();
      mat.transparent = true;
      mat.fragmentNode = buildDisplay(mode)();
      return new THREE.QuadMesh(mat);
    };

    const matA = new THREE.NodeMaterial();
    matA.fragmentNode = denoise();
    this.quads = [new THREE.QuadMesh(matA)];

    const matPass = new THREE.NodeMaterial();
    matPass.fragmentNode = Fn(() => vec4(texture(src, screenUV).rgb, 1))();
    this.passthroughQuad = new THREE.QuadMesh(matPass);

    this.makeTonal = (input) => {
      const mat = new THREE.NodeMaterial();
      mat.fragmentNode = buildTonal(input)();
      return new THREE.QuadMesh(mat);
    };

    // Convolution chain builder: kernel weights are uniforms so edits never recompile shaders
    this.makeConv = (input, out, st) => {
      const size = st.size;
      const radius = (size - 1) / 2;
      const useSrgb = this.convSnap.space === "srgb";
      const weights = Array.from({ length: size * size }, () => uniform(0));
      const bias = uniform(0);
      const amount = uniform(1);

      const mat = new THREE.NodeMaterial();
      mat.fragmentNode = Fn(() => {
        const c = screenUV;
        const read = (dx: number, dy: number) => {
          const s = texture(input.texture, c.add(vec2(dx, dy).mul(texel))).rgb;
          return useSrgb ? srgbEncode(s) : s;
        };
        const center = read(0, 0);
        const acc = vec3(0).toVar();
        for (let j = 0; j < size; j++) {
          for (let i = 0; i < size; i++) {
            acc.addAssign(
              read(i - radius, j - radius).mul(weights[j * size + i]),
            );
          }
        }
        const rawRes = acc.add(bias);
        const res = st.abs ? rawRes.abs() : rawRes;
        const mixed = mix(center, res, amount);
        const color = useSrgb ? srgbDecode(mixed) : mixed;
        return vec4(color, 1);
      })();
      return { quad: new THREE.QuadMesh(mat), out, weights, bias, amount };
    };

    this.rebuildConv();
    this.applyConvValues();

    // Compute Passes D, E, F (WebGPU backend only)
    if (this.hasCompute) {
      const total = w * h;

      // Pass D: 256×4 display histogram
      const histNode = instancedArray(BINS * CHANNELS, "uint");
      const hist = histNode.toAtomic();
      this.histNode = histNode;

      this.clearPass = Fn(() => {
        atomicStore(hist.element(instanceIndex), uint(0));
      })().compute(BINS * CHANNELS);

      const pixels = texture(rtB.texture);
      this.accumPass = Fn(() => {
        If(instanceIndex.lessThan(uint(total)), () => {
          const x = instanceIndex.mod(uint(w));
          const y = instanceIndex.div(uint(w));
          const c = pixels.load(uvec2(x, y)).rgb;
          const luma = dot(c, vec3(LUMA[0], LUMA[1], LUMA[2]));
          const range = max(u.histHi.sub(u.histLo), float(1e-6));

          const bump = (value: TslNode, ch: number) => {
            const t = value.sub(u.histLo).div(range);
            If(t.greaterThanEqual(0).and(t.lessThanEqual(1)), () => {
              const bin: TslNode = (min as TslNode)(
                t.mul(BINS).floor().toUint(),
                uint(BINS - 1),
              );
              atomicAdd(hist.element(bin.add(uint(ch * BINS))), uint(1));
            });
          };
          bump(c.r, 0);
          bump(c.g, 1);
          bump(c.b, 2);
          bump(luma, 3);
        });
      })().compute(total);

      // Pass E: 4096×4 fine extent histogram restricted to visible Region
      const extNode: TslNode = instancedArray(EBINS * CHANNELS, "uint");
      const ext = extNode.toAtomic();
      this.extentNode = extNode;

      this.extentClear = Fn(() => {
        atomicStore(ext.element(instanceIndex), uint(0));
      })().compute(EBINS * CHANNELS);

      const region = this.region;
      this.extentAccum = Fn(() => {
        If(instanceIndex.lessThan(region.count), () => {
          const x = region.x0.add(instanceIndex.mod(region.w)).toFloat();
          const y = region.y0.add(instanceIndex.div(region.w)).toFloat();
          // DataTexture has flipY=false so row 0 (top) is directly at v=0.
          const p = vec2(x.add(0.5).div(w), y.add(0.5).div(h));
          const c: TslNode = clamp(
            srgbEncode((texture(src, p) as TslNode).level(0).rgb),
            0,
            1,
          );
          const luma = dot(c, vec3(LUMA[0], LUMA[1], LUMA[2]));
          const bump = (val: TslNode, ch: number) => {
            const bin: TslNode = (min as TslNode)(
              val.mul(EBINS).floor().toUint(),
              uint(EBINS - 1),
            );
            atomicAdd(ext.element(bin.add(uint(ch * EBINS))), uint(1));
          };
          bump(c.r, 0);
          bump(c.g, 1);
          bump(c.b, 2);
          bump(luma, 3);
        });
      })().compute(total);

      // Pass F: single-pixel picker (adjusted RT_B + original src)
      const pickOut: TslNode = instancedArray(8, "float");
      this.pickOut = pickOut;
      this.pickPass = Fn(() => {
        If(instanceIndex.equal(uint(0)), () => {
          const pSrc = vec2(
            this.pick.x.add(0.5).div(w),
            this.pick.y.add(0.5).div(h),
          );
          const adj: TslNode = (texture(rtB.texture, pSrc) as TslNode).level(
            0,
          ).rgb;
          const orig: TslNode = srgbEncode(
            (texture(src, pSrc) as TslNode).level(0).rgb,
          );
          pickOut.element(0).assign(adj.r);
          pickOut.element(1).assign(adj.g);
          pickOut.element(2).assign(adj.b);
          pickOut.element(4).assign(orig.r);
          pickOut.element(5).assign(orig.g);
          pickOut.element(6).assign(orig.b);
        });
      })().compute(1);
    }
  }

  /**
   * Pass E: Fine 4096×4 extent histogram of the source image restricted to `r`.
   * Returns null on WebGL2 fallback so the caller delegates to the Web Worker.
   */
  async computeExtent(r?: Region): Promise<Uint32Array | null> {
    if (
      !this.hasCompute ||
      !this.extentNode ||
      !this.extentClear ||
      !this.extentAccum ||
      !this.imgW ||
      !this.imgH
    ) {
      return null;
    }
    const extentNode = this.extentNode;
    const w = this.imgW;
    const h = this.imgH;
    const x0 = Math.max(0, Math.min(w - 1, Math.floor(r?.x0 ?? 0)));
    const y0 = Math.max(0, Math.min(h - 1, Math.floor(r?.y0 ?? 0)));
    const x1 = Math.max(x0 + 1, Math.min(w, Math.ceil(r?.x1 ?? w)));
    const y1 = Math.max(y0 + 1, Math.min(h, Math.ceil(r?.y1 ?? h)));
    this.region.x0.value = x0;
    this.region.y0.value = y0;
    this.region.w.value = x1 - x0;
    this.region.count.value = (x1 - x0) * (y1 - y0);

    await this.renderer.computeAsync([
      this.extentClear as THREE.ComputeNode,
      this.extentAccum as THREE.ComputeNode,
    ]);
    const buf = await this.renderer.getArrayBufferAsync(
      (extentNode as unknown as { value: THREE.BufferAttribute }).value,
    );
    return new Uint32Array(buf.slice(0));
  }

  /** Pass F: single-pixel picker returning adjusted and original unstretched RGB. */
  async pickPixel(
    x: number,
    y: number,
  ): Promise<{ adjusted: RGB; original: RGB } | null> {
    if (!this.imgW || !this.imgH) return null;
    const px = Math.max(0, Math.min(this.imgW - 1, Math.floor(x)));
    const py = Math.max(0, Math.min(this.imgH - 1, Math.floor(y)));

    if (this.hasCompute && this.pickPass && this.pickOut) {
      const pickOut = this.pickOut;
      this.pick.x.value = px;
      this.pick.y.value = py;
      await this.renderer.computeAsync(this.pickPass as THREE.ComputeNode);
      const f = new Float32Array(
        await this.renderer.getArrayBufferAsync(
          (pickOut as unknown as { value: THREE.BufferAttribute }).value,
        ),
      );
      return { adjusted: [f[0], f[1], f[2]], original: [f[4], f[5], f[6]] };
    }

    // WebGL2 fallback: read from CPU source mirror + RT_B
    if (this.cpuSource) {
      const idx = (py * this.imgW + px) * 4;
      const d = this.cpuSource.data;
      const orig: RGB = [d[idx] ?? 0, d[idx + 1] ?? 0, d[idx + 2] ?? 0];
      let adj: RGB = orig;
      if (this.rtB) {
        try {
          const out = await this.readOutput();
          const o = (py * out.width + px) * 3;
          adj = [out.data[o] ?? 0, out.data[o + 1] ?? 0, out.data[o + 2] ?? 0];
        } catch {
          // Keep original fallback
        }
      }
      return { adjusted: adj, original: orig };
    }
    return null;
  }

  /** Read back RT_B as RGB floats in 0..1 (handles WebGPU 256-byte row alignment). */
  async readOutput(): Promise<{
    width: number;
    height: number;
    data: Float32Array;
  }> {
    if (!this.rtB) throw new Error("No image loaded");
    const w = this.imgW;
    const h = this.imgH;
    const raw = (await this.renderer.readRenderTargetPixelsAsync(
      this.rtB,
      0,
      0,
      w,
      h,
    )) as Float32Array | Uint16Array;

    const pixelBytes = raw.BYTES_PER_ELEMENT * 4;
    const stride =
      this.backend === "webgpu"
        ? (Math.ceil((w * pixelBytes) / 256) * 256) / pixelBytes
        : w;

    const half = raw instanceof Uint16Array;
    const out = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const s = (y * stride + x) * 4;
        const d = (y * w + x) * 3;
        for (let c = 0; c < 3; c++) {
          const val = raw[s + c];
          out[d + c] = half ? THREE.DataUtils.fromHalfFloat(val) : val;
        }
      }
    }
    return { width: w, height: h, data: out };
  }

  /** Update convolution chain; rebuilds passes only when topology (`key`) changes. */
  setConvolution(snap: ConvSnapshot) {
    this.convSnap = snap;
    if (!this.rtA) return;
    if (snap.key !== this.convKey) this.rebuildConv();
    this.applyConvValues();
  }

  private applyConvValues() {
    this.convSnap.steps.forEach((st, i) => {
      const slot = this.convSteps[i];
      if (!slot) return;
      const w = effectiveWeights(st);
      for (let k = 0; k < slot.weights.length; k++) {
        slot.weights[k].value = w[k] ?? 0;
      }
      slot.bias.value = st.bias;
      slot.amount.value = st.amount;
    });
  }

  private rebuildConv() {
    const steps = this.convSnap.steps;
    const n = steps.length;

    this.convSteps.forEach((s) =>
      (s.quad.material as THREE.Material | null)?.dispose(),
    );
    this.convSteps = [];

    if (n >= 1 && !this.rtP) this.rtP = this.makeRT!();
    if (n >= 2 && !this.rtQ) this.rtQ = this.makeRT!();
    if (n < 2) this.releaseTarget("rtQ");
    if (n < 1) this.releaseTarget("rtP");

    let input = this.rtA!;
    steps.forEach((st, i) => {
      const out = i % 2 === 0 ? this.rtP! : this.rtQ!;
      this.convSteps.push(this.makeConv!(input, out, st));
      input = out;
    });
    this.convOut = input;
    this.convKey = this.convSnap.key;
  }

  private releaseTarget(which: "rtP" | "rtQ") {
    const rt = this[which];
    if (!rt) return;
    const q = this.tonalQuads.get(rt);
    if (q) {
      (q.material as THREE.Material | null)?.dispose();
      this.tonalQuads.delete(rt);
    }
    rt.dispose();
    this[which] = undefined;
  }

  private tonalQuad(): THREE.QuadMesh {
    const input = this.convOut ?? this.rtA!;
    let q = this.tonalQuads.get(input);
    if (!q) {
      q = this.makeTonal!(input);
      this.tonalQuads.set(input, q);
    }
    return q;
  }

  private disposeImage() {
    this.convSteps.forEach((s) =>
      (s.quad.material as THREE.Material | null)?.dispose(),
    );
    this.convSteps = [];
    this.tonalQuads.forEach((q) =>
      (q.material as THREE.Material | null)?.dispose(),
    );
    this.tonalQuads.clear();
    this.rtP?.dispose();
    this.rtQ?.dispose();
    this.rtP = this.rtQ = undefined;
    this.convKey = "";
    this.convOut = undefined;
    this.makeRT = this.makeTonal = this.makeConv = undefined;

    this.src?.dispose();
    this.src = undefined;
    this.rtA?.dispose();
    this.rtB?.dispose();
    this.rtA = this.rtB = undefined;
    this.quads.forEach((q) => (q.material as THREE.Material | null)?.dispose());
    this.quads = [];
    (this.passthroughQuad?.material as THREE.Material | null)?.dispose();
    this.passthroughQuad = undefined;
    this.displayQuads.forEach((q) =>
      (q.material as THREE.Material | null)?.dispose(),
    );
    this.displayQuads.clear();
    this.makeDisplay = undefined;
    this.histNode = this.extentNode = this.pickOut = undefined;
    this.clearPass =
      this.accumPass =
      this.extentClear =
      this.extentAccum =
      this.pickPass =
        undefined;
    this.cpuSource = undefined;
    this.imgW = this.imgH = 0;
  }

  dispose() {
    this.disposed = true;
    this.disposeImage();
    this.lutTex.dispose();
    this.rampTex.dispose();
    if (this.contextLostHandler && this.renderer?.domElement) {
      this.renderer.domElement.removeEventListener(
        "webglcontextlost",
        this.contextLostHandler,
      );
    }
    this.renderer?.dispose();
    this.initialized = false;
  }
}
