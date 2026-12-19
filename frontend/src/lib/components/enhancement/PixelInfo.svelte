<script lang="ts">
  import Panel from "#lib/components/ControlPanel.svelte";
  import ChannelHistogram from "#lib/components/enhancement/ChannelHistogram.svelte";
  import RangeSlider from "#lib/components/enhancement/HistogramRangeSlider.svelte";
  import {
    srgbToHsl,
    srgbToOklch,
    type RGB,
  } from "#lib/contexts/ol_image_viewer/color.js";
  import {
    getEnhancementViewer,
    getParams,
  } from "#lib/contexts/ol_image_viewer/enhancement_params.svelte.js";
  import { BINS } from "#lib/contexts/ol_image_viewer/stretch_stats.js";

  interface Props {
    open?: boolean;
  }

  let { open = true }: Props = $props();

  const viewer = getEnhancementViewer();
  const { values: v } = getParams();
  const bs = $derived(viewer.bs);
  const picked = $derived(bs?.pickedPixel ?? null);

  let logScale = $state(false);

  const maxValue = $derived(
    Math.max(1, 2 ** Math.min(16, Math.max(1, v.bitDepth)) - 1),
  );

  const clamp01 = (val: number) => Math.min(1, Math.max(0, val));
  const byte = (val: number) => Math.round(clamp01(val) * 255);
  const level = (val: number) => Math.round(clamp01(val) * maxValue);
  const hex = (c: RGB) =>
    "#" + c.map((val) => byte(val).toString(16).padStart(2, "0")).join("");
  const deg = (h: number | null) => (h === null ? "—" : `${h.toFixed(1)}°`);
  const pct = (val: number) => `${(val * 100).toFixed(1)}%`;
  const fmtRgbLevel = (c: RGB) =>
    `${level(c[0])}, ${level(c[1])}, ${level(c[2])}`;
  const fmtRgbFloat = (c: RGB) =>
    `${c[0].toFixed(3)}, ${c[1].toFixed(3)}, ${c[2].toFixed(3)}`;

  const hslAdjusted = $derived(picked ? srgbToHsl(picked.adjusted) : null);
  const hslOriginal = $derived(picked ? srgbToHsl(picked.original) : null);
  const oklchAdjusted = $derived(picked ? srgbToOklch(picked.adjusted) : null);
  const oklchOriginal = $derived(picked ? srgbToOklch(picked.original) : null);

  const lumaOf = (c: RGB) => c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;

  const isMono = $derived(bs?.isMonoDisplay ?? true);
  const histData = $derived(bs?.displayHistogram ?? new Uint32Array(BINS * 4));
  const expectedTotal = $derived.by(() => {
    if (!bs) return null;
    const [w, h] = bs.imageSize;
    const total = w * h;
    if (total <= 0) return null;
    if (bs.activeBackend === "webgpu") return total;
    const stride = Math.max(1, Math.floor(total / 65536));
    return Math.ceil(total / stride);
  });

  const channels = $derived.by(() => {
    if (isMono) {
      const bandLabel = bs?.isComplex
        ? "Intensity"
        : (bs?.bandLabels[bs.bandMapping[0]] ?? "Value");
      return [
        {
          id: "mono",
          label: bandLabel,
          color: "rgba(226, 232, 240, 0.72)",
          offset: BINS * 3,
          marker: picked ? lumaOf(picked.adjusted) : null,
        },
      ];
    }

    return [
      {
        id: "r",
        label: `R · ${bs?.bandLabels[bs.bandMapping[0]] ?? "Band 1"}`,
        color: "rgba(239, 68, 68, 0.72)",
        offset: 0,
        marker: picked ? picked.adjusted[0] : null,
      },
      {
        id: "g",
        label: `G · ${bs?.bandLabels[bs.bandMapping[1]] ?? "Band 2"}`,
        color: "rgba(34, 197, 94, 0.72)",
        offset: BINS,
        marker: picked ? picked.adjusted[1] : null,
      },
      {
        id: "b",
        label: `B · ${bs?.bandLabels[bs.bandMapping[2]] ?? "Band 3"}`,
        color: "rgba(59, 130, 246, 0.72)",
        offset: BINS * 2,
        marker: picked ? picked.adjusted[2] : null,
      },
      {
        id: "l",
        label: "Luma",
        color: "rgba(226, 232, 240, 0.65)",
        offset: BINS * 3,
        marker: picked ? lumaOf(picked.adjusted) : null,
      },
    ];
  });
</script>

<Panel title="Pixel Info" {open}>
  {#if picked && hslAdjusted && hslOriginal && oklchAdjusted && oklchOriginal}
    <div class="pixel">
      <div class="swatches">
        <figure>
          <div class="swatch" style:background={hex(picked.original)}></div>
          <figcaption>Original</figcaption>
        </figure>
        <figure>
          <div class="swatch" style:background={hex(picked.adjusted)}></div>
          <figcaption>Adjusted</figcaption>
        </figure>
      </div>

      <dl class="metrics">
        <dt>Position</dt>
        <dd>{picked.imageX}, {picked.imageY}</dd>

        {#if picked.projected}
          <dt>Lon / Lat</dt>
          <dd>
            {picked.projected.lon.toFixed(5)}, {picked.projected.lat.toFixed(5)}
          </dd>
        {/if}

        <dt class="wrap-row">Orig RGB</dt>
        <dd class="wrap-row">
          <span>{fmtRgbLevel(picked.original)}</span>
          <span class="sub">{fmtRgbFloat(picked.original)}</span>
        </dd>

        <dt class="wrap-row">Adj RGB</dt>
        <dd class="wrap-row">
          <span>{fmtRgbLevel(picked.adjusted)}</span>
          <span class="sub">{fmtRgbFloat(picked.adjusted)}</span>
        </dd>

        <dt>Hex</dt>
        <dd>{hex(picked.original)} → {hex(picked.adjusted)}</dd>

        <dt>Orig HSL</dt>
        <dd>
          {deg(hslOriginal.h)}, {pct(hslOriginal.s)}, {pct(hslOriginal.l)}
        </dd>

        <dt>Adj HSL</dt>
        <dd>
          {deg(hslAdjusted.h)}, {pct(hslAdjusted.s)}, {pct(hslAdjusted.l)}
        </dd>

        <dt>Orig OKLCH</dt>
        <dd>
          {pct(oklchOriginal.l)}, {oklchOriginal.c.toFixed(3)}, {deg(
            oklchOriginal.h,
          )}
        </dd>

        <dt>Adj OKLCH</dt>
        <dd>
          {pct(oklchAdjusted.l)}, {oklchAdjusted.c.toFixed(3)}, {deg(
            oklchAdjusted.h,
          )}
        </dd>
      </dl>
    </div>
  {:else}
    <p class="empty-hint">
      Click anywhere on the image to inspect pixel color values.
    </p>
  {/if}

  <div class="hist-section">
    <div class="hist-list">
      {#each channels as ch (ch.id)}
        <ChannelHistogram
          label={ch.label}
          color={ch.color}
          bins={histData}
          offset={ch.offset}
          count={BINS}
          lo={v.histLo}
          hi={v.histHi}
          {logScale}
          markerValue={ch.marker}
          {expectedTotal}
        />
      {/each}
    </div>

    <RangeSlider bind:lo={v.histLo} bind:hi={v.histHi} />

    <label class="log-toggle">
      <input type="checkbox" bind:checked={logScale} />
      Logarithmic counts
    </label>
  </div>
</Panel>

<style>
  .pixel {
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
  }

  .swatches {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--size-sm);
  }

  .swatches figure {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .swatch {
    height: 2rem;
    border-radius: var(--size-xs);
    border: 1px solid oklch(var(--color-secondary) / 0.45);
  }

  .swatches figcaption {
    font-size: var(--text-2xs);
    color: oklch(var(--color-text) / 0.72);
    text-align: center;
  }

  .metrics {
    display: grid;
    grid-template-columns: 4.5rem minmax(0, 1fr);
    gap: 0.25rem 0.45rem;
    margin: 0;
    padding: var(--size-sm);
    border-radius: var(--size-xs);
    background-color: oklch(var(--color-primary-accent));
    font-size: var(--text-2xs);
    font-variant-numeric: tabular-nums;
  }

  .metrics dt {
    color: oklch(var(--color-text) / 0.65);
    white-space: nowrap;
  }

  .metrics dd {
    margin: 0;
    color: oklch(var(--color-text) / 0.92);
    text-align: right;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .metrics dd.wrap-row {
    display: flex;
    flex-direction: column;
    white-space: normal;
  }

  .metrics .sub {
    color: oklch(var(--color-text) / 0.62);
    font-size: 0.65rem;
  }

  .empty-hint {
    margin: 0;
    font-size: var(--text-2xs);
    color: oklch(var(--color-text) / 0.68);
    line-height: 1.35;
  }

  .hist-section {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding-top: 0.25rem;
  }

  .hist-list {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .log-toggle {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    font-size: var(--text-2xs);
    color: oklch(var(--color-text) / 0.82);
    cursor: pointer;
  }

  .log-toggle input {
    accent-color: oklch(var(--color-secondary));
    margin: 0;
  }
</style>
