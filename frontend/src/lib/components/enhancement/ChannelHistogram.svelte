<script lang="ts">
  interface Props {
    label: string;
    color: string;
    bins: Uint32Array | ArrayLike<number>;
    offset: number;
    count: number;
    lo: number;
    hi: number;
    logScale: boolean;
    markerValue: number | null;
    expectedTotal?: number | null;
  }

  let {
    label,
    color,
    bins,
    offset,
    count,
    lo,
    hi,
    logScale,
    markerValue,
    expectedTotal = null,
  }: Props = $props();

  let canvas = $state<HTMLCanvasElement | null>(null);
  let width = $state(240);
  const HEIGHT = 42;

  const stats = $derived.by(() => {
    let total = 0;
    let inRange = 0;
    let weightedSum = 0;
    let peak = 1;
    const span = Math.max(hi - lo, 1e-6);

    for (let i = 0; i < count; i++) {
      const c = bins[offset + i] ?? 0;
      total += c;
      if (c > peak) peak = c;
      const v = lo + ((i + 0.5) / count) * span;
      weightedSum += v * c;
      if (v >= lo && v <= hi) inRange += c;
    }

    const mean = total > 0 ? weightedSum / total : null;
    const denom = expectedTotal && expectedTotal > 0 ? expectedTotal : total;
    const pct = denom > 0 ? Math.min(100, (inRange / denom) * 100) : null;
    return { total, peak, mean, pct };
  });

  $effect(() => {
    const el = canvas;
    if (!el) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(40, Math.round(width));
    const h = HEIGHT;

    if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
    }

    const ctx = el.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Subtle baseline
    ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h - 0.5);
    ctx.lineTo(w, h - 0.5);
    ctx.stroke();

    const { peak, total } = stats;
    if (total > 0) {
      const logPeak = Math.log1p(peak);
      const barW = w / count;
      ctx.fillStyle = color;
      for (let i = 0; i < count; i++) {
        const c = bins[offset + i] ?? 0;
        if (c <= 0) continue;
        const norm = logScale
          ? Math.log1p(c) / Math.max(logPeak, 1e-6)
          : c / peak;
        const bh = Math.max(1, norm * (h - 3));
        const x = i * barW;
        ctx.fillRect(x, h - 1 - bh, Math.max(1, barW + 0.25), bh);
      }
    }

    // Dashed vertical pixel marker line
    if (markerValue !== null && Number.isFinite(markerValue)) {
      const span = Math.max(hi - lo, 1e-6);
      const t = (markerValue - lo) / span;
      if (t >= 0 && t <= 1) {
        const mx = Math.round(t * (w - 1)) + 0.5;
        ctx.save();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 2]);
        ctx.beginPath();
        ctx.moveTo(mx, 0);
        ctx.lineTo(mx, h);
        ctx.stroke();
        ctx.restore();
      }
    }
  });
</script>

<div class="hist-card">
  <div class="hist-meta">
    <span class="hist-label">
      <span class="swatch-dot" style:background={color} aria-hidden="true"
      ></span>
      {label}
    </span>
    <span class="hist-stats">
      {#if stats.mean !== null}
        μ {stats.mean.toFixed(2)} · {stats.pct?.toFixed(0)}%
      {:else}
        —
      {/if}
    </span>
  </div>
  <div class="canvas-wrap" bind:clientWidth={width}>
    <canvas
      bind:this={canvas}
      style:width="100%"
      style:height="{HEIGHT}px"
      aria-label="{label} histogram"
    ></canvas>
  </div>
</div>

<style>
  .hist-card {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    min-width: 0;
  }

  .hist-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.35rem;
    font-size: var(--text-2xs);
    color: oklch(var(--color-text) / 0.78);
    font-variant-numeric: tabular-nums;
  }

  .hist-label {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-weight: 600;
  }

  .swatch-dot {
    width: 0.45rem;
    height: 0.45rem;
    border-radius: 999px;
    flex-shrink: 0;
  }

  .hist-stats {
    flex-shrink: 0;
    color: oklch(var(--color-text) / 0.65);
  }

  .canvas-wrap {
    width: 100%;
    border-radius: var(--size-xs);
    background-color: oklch(var(--color-primary-accent));
    border: 1px solid oklch(var(--color-secondary) / 0.22);
    overflow: hidden;
  }

  canvas {
    display: block;
  }
</style>
