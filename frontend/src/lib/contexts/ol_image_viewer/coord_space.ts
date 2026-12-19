import Projection from "ol/proj/Projection";
import type { Extent } from "ol/extent";

/**
 * Display coordinate space for a GeoTIFF image:
 * - "projected": native GeoTIFF CRS / projected coordinate space
 * - "rpc_pixel": image pixel coordinate space (used when RPC metadata is present)
 */
export type CoordinateSpaceMode = "projected" | "rpc_pixel";

export interface RpcPixelCoord {
  pixel: number; // x (column), 0..width
  line: number; // y (row), 0..height (y down)
}

export interface RpcProjectedCoord {
  lon: number;
  lat: number;
  elevation?: number;
}

/**
 * Pluggable contract for translating between pixel coordinates and
 * projected / geographic coordinates via a planned backend RPC API.
 */
export interface RpcCoordinateClient {
  pixelToProjected(
    imageId: string,
    coord: RpcPixelCoord,
  ): Promise<RpcProjectedCoord | null>;
  projectedToPixel(
    imageId: string,
    coord: RpcProjectedCoord,
  ): Promise<RpcPixelCoord | null>;
}

/**
 * Default backend API hook for planned RPC projection endpoints.
 * Gracefully returns null if the backend endpoint is not yet implemented.
 */
export class BackendRpcCoordinateClient implements RpcCoordinateClient {
  async pixelToProjected(
    imageId: string,
    coord: RpcPixelCoord,
  ): Promise<RpcProjectedCoord | null> {
    try {
      const response = await fetch("/api/rpc/pixel-to-projected", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: imageId,
          pixel: coord.pixel,
          line: coord.line,
        }),
      });
      if (!response.ok) return null;
      return (await response.json()) as RpcProjectedCoord;
    } catch {
      return null;
    }
  }

  async projectedToPixel(
    imageId: string,
    coord: RpcProjectedCoord,
  ): Promise<RpcPixelCoord | null> {
    try {
      const response = await fetch("/api/rpc/projected-to-pixel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: imageId,
          lon: coord.lon,
          lat: coord.lat,
          elevation: coord.elevation ?? 0,
        }),
      });
      if (!response.ok) return null;
      return (await response.json()) as RpcPixelCoord;
    } catch {
      return null;
    }
  }
}

export interface PixelProjectionBundle {
  projection: Projection;
  extent: Extent;
  width: number;
  height: number;
}

/**
 * Creates an OpenLayers pixel-space projection spanning [0, 0, width, height].
 * Y grows upward in OpenLayers view coords, while image line index grows downward,
 * so helper converters handle the sign cleanly at the boundary.
 */
export function createPixelProjection(
  width: number,
  height: number,
  code = "EPSG:IMAGE_PIXEL",
): PixelProjectionBundle {
  const extent: Extent = [0, 0, width, height];
  const projection = new Projection({
    code,
    units: "pixels",
    extent,
  });
  return { projection, extent, width, height };
}

/** Convert OpenLayers pixel-space coordinate (y up) to image pixel coordinate (y down). */
export function olCoordToImagePixel(
  coord: [number, number],
  imageHeight: number,
): RpcPixelCoord {
  return {
    pixel: coord[0],
    line: imageHeight - coord[1],
  };
}

/** Convert image pixel coordinate (y down) to OpenLayers pixel-space coordinate (y up). */
export function imagePixelToOlCoord(
  pixel: RpcPixelCoord,
  imageHeight: number,
): [number, number] {
  return [pixel.pixel, imageHeight - pixel.line];
}

/**
 * Detects whether a GeoTIFF image carries RPC metadata (either via server metadata
 * flag or embedded TIFF tag 50844 / MODEL_RPCCOEFFICIENTTAG).
 */
export function detectHasRpc(
  serverFlag: boolean | undefined,
  fileDirectory?: Record<string, unknown> | null,
): boolean {
  if (serverFlag === true) return true;
  if (!fileDirectory) return false;
  // GeoTIFF / GDAL standard RPC tag (RPCCoefficientTag = 50844)
  if ("RPCCoefficientTag" in fileDirectory || "50844" in fileDirectory) {
    return true;
  }
  const gdalMeta = fileDirectory.GDAL_METADATA;
  if (typeof gdalMeta === "string" && /RPC_/i.test(gdalMeta)) {
    return true;
  }
  return false;
}
