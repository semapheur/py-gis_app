<script lang="ts">
  interface Props {
    lo: number;
    hi: number;
    min?: number;
    max?: number;
    step?: number;
  }

  let {
    lo = $bindable(0),
    hi = $bindable(1),
    min = 0,
    max = 1,
    step = 0.01,
  }: Props = $props();

  const minGap = $derived(step);

  const loPct = $derived(((lo - min) / Math.max(max - min, 1e-6)) * 100);
  const hiPct = $derived(((hi - min) / Math.max(max - min, 1e-6)) * 100);

  function onLoInput(e: Event) {
    const val = Number((e.currentTarget as HTMLInputElement).value);
    lo = Math.min(val, hi - minGap);
  }

  function onHiInput(e: Event) {
    const val = Number((e.currentTarget as HTMLInputElement).value);
    hi = Math.max(val, lo + minGap);
  }
</script>

<div class="range-wrap">
  <div class="range-meta">
    <span>Range</span>
    <span class="range-vals">{lo.toFixed(2)} – {hi.toFixed(2)}</span>
  </div>
  <div class="dual-slider">
    <div class="track"></div>
    <div
      class="track-active"
      style:left="{loPct}%"
      style:width="{Math.max(0, hiPct - loPct)}%"
    ></div>
    <input
      type="range"
      class="thumb thumb-lo"
      aria-label="Histogram minimum"
      {min}
      {max}
      {step}
      value={lo}
      oninput={onLoInput}
    />
    <input
      type="range"
      class="thumb thumb-hi"
      aria-label="Histogram maximum"
      {min}
      {max}
      {step}
      value={hi}
      oninput={onHiInput}
    />
  </div>
</div>

<style>
  .range-wrap {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .range-meta {
    display: flex;
    justify-content: space-between;
    font-size: var(--text-2xs);
    color: oklch(var(--color-text) / 0.72);
    font-variant-numeric: tabular-nums;
  }

  .range-vals {
    color: oklch(var(--color-text) / 0.9);
  }

  .dual-slider {
    position: relative;
    height: 1.15rem;
    display: flex;
    align-items: center;
  }

  .track,
  .track-active {
    position: absolute;
    height: 0.22rem;
    border-radius: 999px;
    pointer-events: none;
  }

  .track {
    left: 0;
    right: 0;
    background-color: oklch(var(--color-secondary) / 0.28);
  }

  .track-active {
    background-color: oklch(var(--color-secondary));
  }

  .thumb {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    appearance: none;
    background: transparent;
    pointer-events: none;
  }

  .thumb::-webkit-slider-thumb {
    appearance: none;
    pointer-events: auto;
    width: 0.78rem;
    height: 0.78rem;
    border-radius: 999px;
    background-color: oklch(var(--color-text));
    border: 2px solid oklch(var(--color-secondary));
    cursor: grab;
  }

  .thumb::-moz-range-thumb {
    pointer-events: auto;
    width: 0.78rem;
    height: 0.78rem;
    border-radius: 999px;
    background-color: oklch(var(--color-text));
    border: 2px solid oklch(var(--color-secondary));
    cursor: grab;
  }

  .thumb:focus-visible {
    outline: none;
  }

  .thumb:focus-visible::-webkit-slider-thumb {
    box-shadow: 0 0 0 2px oklch(var(--color-secondary) / 0.6);
  }

  .thumb-hi {
    z-index: 2;
  }

  .thumb-lo {
    z-index: 3;
  }
</style>
