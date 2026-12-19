<script lang="ts">
  import Badge from "#lib/components/Badge.svelte";
  import { type ImageMetadata } from "#lib/utils/types.js";
  import { type BBox } from "#lib/utils/geo/bbox.js";

  interface Props {
    image: ImageMetadata;
    extent?: GeoJSON.Polygon | BBox | null;
    onHoverImage?: (image: ImageMetadata | null) => void;
  }

  const MAX_ZOOM = 20;

  const { image, extent = null, onHoverImage }: Props = $props();

  function toBbox(
    geom: GeoJSON.Polygon | BBox | null | undefined,
  ): BBox | null {
    if (!geom) return null;
    if (Array.isArray(geom)) {
      return geom.length === 4 && geom.every(Number.isFinite) ? geom : null;
    }

    const ring = geom.coordinates?.[0];
    if (!ring || ring.length === 0) return null;

    let west = Infinity;
    let south = Infinity;
    let east = -Infinity;
    let north = -Infinity;

    for (const coord of ring) {
      const [lon, lat] = coord;
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
      if (lon < west) west = lon;
      if (lon > east) east = lon;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
    }

    return west < east && south < north ? [west, south, east, north] : null;
  }

  function computeExtentTransform(
    footprint: GeoJSON.Polygon | null | undefined,
    target: GeoJSON.Polygon | BBox | null | undefined,
  ): string | null {
    const imgBbox = toBbox(footprint);
    const extBbox = toBbox(target);
    if (!imgBbox || !extBbox) return null;

    const [iw, is, ie, in_] = imgBbox;
    const [ew, es, ee, en] = extBbox;

    // Intersect target extent with the image footprint
    const w = Math.max(iw, ew);
    const s = Math.max(is, es);
    const e = Math.min(ie, ee);
    const n = Math.min(in_, en);

    // No overlap — extent is outside the image
    if (w >= e || s >= n) return null;

    const imgW = ie - iw;
    const imgH = in_ - is;

    const uMin = (w - iw) / imgW;
    const uMax = (e - iw) / imgW;
    // Image Y axis increases downward from north to south
    const vMin = (in_ - n) / imgH;
    const vMax = (in_ - s) / imgH;

    const boxW = uMax - uMin;
    const boxH = vMax - vMin;

    // Skip zoom if extent covers effectively the entire image
    if (boxW >= 0.999 && boxH >= 0.999) return null;

    const scale = Math.max(1, Math.min(1 / boxW, 1 / boxH, MAX_ZOOM));
    const cx = (uMin + uMax) / 2;
    const cy = (vMin + vMax) / 2;

    const minT = 1 - scale;
    const tx = Math.min(0, Math.max(minT, 0.5 - scale * cx));
    const ty = Math.min(0, Math.max(minT, 0.5 - scale * cy));

    return `translate(${tx * 100}%, ${ty * 100}%) scale(${scale})`;
  }

  const extentTransform = $derived(
    computeExtentTransform(image.footprint, extent),
  );

  const datetime = $derived(new Date(image.datetime_collected));
  const gsd = $derived(
    Math.max(
      image.ground_sample_distance_row,
      image.ground_sample_distance_row,
    ),
  );

  const formattedProps = $derived({
    href: `/view/${image.id}`,
    dateText: datetime.toISOString().slice(0, 10),
    timeText: datetime.toTimeString().slice(0, 8),
    coverage: Number.isFinite(image.coverage)
      ? `${(image.coverage * 100).toFixed(0)}%`
      : null,
    gsd_text: `${(gsd * 100).toFixed(2)}cm`,
    azimuth_angle: `${image.azimuth_angle.toFixed(0)}°`,
    look_angle: `${image.look_angle.toFixed(0)}°`,
  });
</script>

<a href={formattedProps.href} class="card-link">
  <div class="card">
    <div
      class="thumbnail-frame"
      role="presentation"
      onmouseenter={() => onHoverImage?.(image)}
    >
      <img
        src={`/thumbnails/${image.filename}.png`}
        alt={image.filename}
        style:transform={extentTransform}
      />
    </div>

    <div class="header">
      <div class="parameter-badges">
        {#if formattedProps.coverage !== null}
          <Badge tooltip="Coverage">
            {formattedProps.coverage}
          </Badge>
        {/if}
        {#if image.interpretation_rating !== null}
          <Badge tooltip="Image interpretation rating scale">
            {image.interpretation_rating}
          </Badge>
        {/if}
        <Badge tooltip="Ground sample distance">
          {formattedProps.gsd_text}
        </Badge>
        <Badge tooltip="Azimuth angle">
          {formattedProps.azimuth_angle}
        </Badge>
        <Badge tooltip="Look angle">
          {formattedProps.look_angle}
        </Badge>
      </div>
    </div>

    <div class="footer">
      {formattedProps.dateText}
      {formattedProps.timeText}
    </div>
  </div>
</a>

<style>
  .card-link {
    color: inherit;
  }

  .card {
    position: relative;
    width: 100%;
    border-radius: var(--size-sm);
    overflow: hidden;
  }

  .header {
    position: absolute;
    top: 0;
    display: flex;
    width: 100%;
  }

  .parameter-badges {
    width: 80%;
    display: flex;
    gap: var(--size-sm);
    padding: var(--size-sm);
  }

  .footer {
    position: absolute;
    bottom: 0;
    width: 100%;
    background: rgba(0, 0, 0, 0.65);
    color: white;
    text-align: center;
  }

  .thumbnail-frame {
    width: 100%;
    aspect-ratio: 16/9;
    overflow: hidden;
  }

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    transform-origin: 0 0;
    display: block;
    filter: brightness(5);
  }
</style>
