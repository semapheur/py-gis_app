<script lang="ts">
  import { getImageViewerController } from "#lib/contexts/ol_image_viewer/controller.svelte.js";
  import { BINS } from "#lib/contexts/ol_image_viewer/stretch_stats.js";

  const viewer = getImageViewerController();
  const bs = $derived(viewer.bandStretch);

  // Compact 256-bin SVG histogram paths (R, G, B, luma)
  const histPaths = $derived.by(() => {
    const h = bs?.displayHistogram;
    const w = 256;
    const height = 56;
    if (!h || h.length < BINS * 4) {
      return { r: "", g: "", b: "", l: "" };
    }
    let peak = 1;
    for (let i = 0; i < h.length; i++) {
      if (h[i] > peak) peak = h[i];
    }
    const build = (ch: number) => {
      const off = ch * BINS;
      let d = `M 0 ${height}`;
      for (let i = 0; i < BINS; i++) {
        const val = Math.sqrt(h[off + i] / peak);
        const y = height - val * (height - 2);
        d += ` L ${i} ${y.toFixed(1)}`;
      }
      d += ` L ${w} ${height} Z`;
      return d;
    };
    return {
      r: build(0),
      g: build(1),
      b: build(2),
      l: build(3),
    };
  });
</script>

<svg
  class="histogram"
  viewBox="0 0 256 56"
  preserveAspectRatio="none"
  aria-label="Display histogram"
>
  {#if bs && !bs.singleBand}
    <path d={histPaths.r} fill="rgba(239, 68, 68, 0.28)" />
    <path d={histPaths.g} fill="rgba(34, 197, 94, 0.28)" />
    <path d={histPaths.b} fill="rgba(59, 130, 246, 0.28)" />
  {/if}
  <path d={histPaths.l} fill="rgba(229, 231, 235, 0.35)" />
</svg>

<style>
  .histogram {
    width: 100%;
    height: 3.5rem;
    background-color: oklch(var(--color-primary-accent));
    border-radius: var(--size-xs);
    display: block;
  }
</style>
