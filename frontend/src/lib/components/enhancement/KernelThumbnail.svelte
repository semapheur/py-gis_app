<script lang="ts">
  interface Props {
    size: number;
    weights: readonly number[];
    pixelSize?: number;
  }

  let { size, weights, pixelSize = 36 }: Props = $props();

  const maxAbs = $derived.by(() => {
    let m = 0;
    for (let i = 0; i < weights.length; i++) {
      const a = Math.abs(weights[i] ?? 0);
      if (a > m) m = a;
    }
    return m || 1;
  });

  function cellFill(val: number): string {
    if (Math.abs(val) < 1e-6) return "rgba(255, 255, 255, 0.08)";
    const t = Math.min(1, Math.abs(val) / maxAbs);
    const alpha = (0.25 + 0.72 * t).toFixed(2);
    return val > 0
      ? `oklch(var(--color-secondary) / ${alpha})`
      : `oklch(var(--color-negative) / ${alpha})`;
  }
</script>

<svg
  class="kernel-thumb"
  width={pixelSize}
  height={pixelSize}
  viewBox="0 0 {size} {size}"
  shape-rendering="crispEdges"
  aria-hidden="true"
>
  {#each weights as w, idx (idx)}
    <rect
      x={idx % size}
      y={Math.floor(idx / size)}
      width="0.92"
      height="0.92"
      fill={cellFill(w)}
    />
  {/each}
</svg>

<style>
  .kernel-thumb {
    display: block;
    flex-shrink: 0;
    border-radius: 3px;
    background-color: oklch(var(--color-primary));
    border: 1px solid oklch(var(--color-secondary) / 0.35);
    padding: 2px;
  }
</style>
