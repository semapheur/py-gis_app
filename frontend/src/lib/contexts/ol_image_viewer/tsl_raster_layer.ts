import Layer, { type Options as LayerOptions } from "ol/layer/Layer";
import LayerRenderer from "ol/renderer/Layer";
import type { FrameState } from "ol/Map";
import type { Extent } from "ol/extent";
import type { Coordinate } from "ol/coordinate";
import { TslPipeline, type GpuBackend, type Region } from "./tsl_pipeline.js";
import type { CoordinateSpaceMode } from "./coord_space.js";

export interface TslRasterLayerOptions extends LayerOptions<any> {
  pipeline: TslPipeline;
  extent: Extent;
  coordMode: CoordinateSpaceMode;
  onCanvasReady?: (canvas: HTMLCanvasElement) => void;
}

/**
 * Convert an OpenLayers coordinate into texture pixel coordinates (y-down: 0 = top)
 * within the currently loaded GPU texture extent (`loadedExtent`).
 */
export function olCoordToTexel(
  coord: Coordinate,
  extent: Extent,
  _coordMode: CoordinateSpaceMode,
  imgW: number,
  imgH: number,
): [number, number] {
  const [minX, minY, maxX, maxY] = extent;
  const spanX = Math.max(maxX - minX, 1e-9);
  const spanY = Math.max(maxY - minY, 1e-9);
  return [
    ((coord[0] - minX) / spanX) * imgW,
    ((maxY - coord[1]) / spanY) * imgH,
  ];
}

/**
 * Convert an OpenLayers visible extent into a clamped pixel Region relative to
 * the given `targetExtent` and pixel dimensions (`width × height`).
 */
export function olExtentToPixelRegion(
  viewExtent: Extent,
  targetExtent: Extent,
  width: number,
  height: number,
): Region | null {
  if (width <= 0 || height <= 0) return null;
  const [minX, minY, maxX, maxY] = targetExtent;
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (spanX <= 0 || spanY <= 0) return null;

  const [vx0, vy0, vx1, vy1] = viewExtent;
  const x0 = Math.max(
    0,
    Math.min(width - 1, Math.floor(((vx0 - minX) / spanX) * width)),
  );
  const x1 = Math.max(
    x0 + 1,
    Math.min(width, Math.ceil(((vx1 - minX) / spanX) * width)),
  );
  const y0 = Math.max(
    0,
    Math.min(height - 1, Math.floor(((maxY - vy1) / spanY) * height)),
  );
  const y1 = Math.max(
    y0 + 1,
    Math.min(height, Math.ceil(((maxY - vy0) / spanY) * height)),
  );

  if (x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1 };
}

class TslRasterLayerRenderer extends LayerRenderer<TslRasterLayer> {
  readonly canvas: HTMLCanvasElement;
  readonly container: HTMLDivElement;
  private lastW = 0;
  private lastH = 0;

  constructor(layer: TslRasterLayer) {
    super(layer);
    this.container = document.createElement("div");
    this.container.className = "ol-layer tsl-raster-layer";
    this.container.style.position = "absolute";
    this.container.style.width = "100%";
    this.container.style.height = "100%";
    this.container.style.left = "0";
    this.container.style.top = "0";
    this.container.style.pointerEvents = "none";

    this.canvas = document.createElement("canvas");
    this.canvas.style.position = "absolute";
    this.canvas.style.left = "0";
    this.canvas.style.top = "0";
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    this.canvas.style.pointerEvents = "none";
    this.container.appendChild(this.canvas);

    layer.notifyCanvasReady(this.canvas);
  }

  override prepareFrame(_frameState: FrameState): boolean {
    const layer = this.getLayer();
    return Boolean(layer.pipeline.isInitialized);
  }

  override renderFrame(frameState: FrameState): HTMLElement {
    const layer = this.getLayer();
    const pipeline = layer.pipeline;
    const [cssW, cssH] = frameState.size;
    const opacity =
      frameState.layerStatesArray[frameState.layerIndex]?.opacity ?? 1;
    this.container.style.opacity = String(opacity);

    if (cssW > 0 && cssH > 0 && (cssW !== this.lastW || cssH !== this.lastH)) {
      this.lastW = cssW;
      this.lastH = cssH;
      pipeline.resize(cssW, cssH);
    }

    const [imgW, imgH] = pipeline.imageSize;
    if (pipeline.isInitialized && imgW > 0 && imgH > 0) {
      const { center, resolution, rotation } = frameState.viewState;
      // Map view coords against `loadedExtent` (the exact extent covered by the
      // currently loaded GPU texture/tile window) so zooming and panning keep
      // vector annotations pixel-locked even when a zoomed-in tile is active.
      const extent = layer.loadedExtent;
      const [cx, cy] = olCoordToTexel(
        center,
        extent,
        layer.coordMode,
        imgW,
        imgH,
      );
      const safeRes = Math.max(resolution, 1e-9);
      const unitsPerTexelX = Math.max((extent[2] - extent[0]) / imgW, 1e-9);
      const unitsPerTexelY = Math.max((extent[3] - extent[1]) / imgH, 1e-9);
      const zoomX = unitsPerTexelX / safeRes;
      const zoomY = unitsPerTexelY / safeRes;
      pipeline.setView(cx, cy, zoomX, zoomY, rotation);
      // Cheap Pass C redraw — zero denoise/conv/tonal recompute on pan/zoom/rotate
      pipeline.drawView();
    }

    return this.container;
  }

  override disposeInternal() {
    this.container.remove();
    super.disposeInternal();
  }
}

/**
 * Custom OpenLayers Layer hosting a Three.js WebGPU / TSL raster pipeline.
 * All OpenLayers vector/annotation/label layers remain composited above it.
 */
export class TslRasterLayer extends Layer<any, TslRasterLayerRenderer> {
  readonly pipeline: TslPipeline;
  /** Full GeoTIFF extent in the active OpenLayers view projection. */
  imageExtent: Extent;
  /** Extent covered by the currently uploaded GPU texture window/overview. */
  loadedExtent: Extent;
  coordMode: CoordinateSpaceMode;
  private onCanvasReady?: (canvas: HTMLCanvasElement) => void;
  private canvasRef: HTMLCanvasElement | null = null;

  constructor(options: TslRasterLayerOptions) {
    const { pipeline, extent, coordMode, onCanvasReady, ...layerOpts } =
      options;
    super(layerOpts);
    this.pipeline = pipeline;
    this.imageExtent = extent.slice() as Extent;
    this.loadedExtent = extent.slice() as Extent;
    this.coordMode = coordMode;
    this.onCanvasReady = onCanvasReady;
  }

  get canvas(): HTMLCanvasElement | null {
    return this.canvasRef;
  }

  get activeBackend(): GpuBackend {
    return this.pipeline.backend;
  }

  notifyCanvasReady(canvas: HTMLCanvasElement) {
    this.canvasRef = canvas;
    this.onCanvasReady?.(canvas);
  }

  updateExtent(extent: Extent, coordMode: CoordinateSpaceMode) {
    this.imageExtent = extent.slice() as Extent;
    this.loadedExtent = extent.slice() as Extent;
    this.coordMode = coordMode;
    this.changed();
  }

  setLoadedExtent(extent: Extent) {
    this.loadedExtent = extent.slice() as Extent;
    this.changed();
  }

  override createRenderer(): TslRasterLayerRenderer {
    return new TslRasterLayerRenderer(this);
  }

  override disposeInternal() {
    this.pipeline.dispose();
    super.disposeInternal();
  }
}
