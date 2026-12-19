<script lang="ts">
  let {
    fn,
    size = 160,
  }: {
    fn: (x: number) => number;
    size?: number;
  } = $props();

  const STEPS = 64;
  const PAD = 6;
  const inner = $derived(Math.max(1, size - PAD * 2));
  const clamp01 = (v: number) =>
    Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;

  const path = $derived.by(() => {
    let d = "";
    for (let i = 0; i <= STEPS; i++) {
      const u = i / STEPS;
      const y = clamp01(fn(u));
      const px = PAD + u * inner;
      const py = PAD + (1 - y) * inner;
      d += `${i ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`;
    }
    return d;
  });
</script>

<svg
  class="curve-plot"
  width={size}
  height={size}
  viewBox="0 0 {size} {size}"
  aria-hidden="true"
>
  <rect x={PAD} y={PAD} width={inner} height={inner} rx="3" class="well" />
  {#each [0.25, 0.5, 0.75] as t (t)}
    <line
      class="grid"
      x1={PAD + t * inner}
      x2={PAD + t * inner}
      y1={PAD}
      y2={PAD + inner}
    />
    <line
      class="grid"
      x1={PAD}
      x2={PAD + inner}
      y1={PAD + t * inner}
      y2={PAD + t * inner}
    />
  {/each}
  <line class="identity" x1={PAD} y1={PAD + inner} x2={PAD + inner} y2={PAD} />
  <path class="curve" d={path} />
</svg>

<style>
  .curve-plot {
    display: block;
    width: 100%;
    height: auto;
  }

  .well {
    fill: oklch(var(--color-primary-accent));
    stroke: oklch(var(--color-secondary) / 0.45);
    stroke-width: 1;
  }

  .grid {
    stroke: oklch(var(--color-secondary) / 0.28);
    stroke-width: 1;
  }

  .identity {
    stroke: oklch(var(--color-text) / 0.4);
    stroke-width: 1;
    stroke-dasharray: 4 3;
  }

  .curve {
    fill: none;
    stroke: oklch(var(--color-secondary));
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
</style>
