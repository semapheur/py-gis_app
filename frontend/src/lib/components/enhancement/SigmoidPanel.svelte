<script lang="ts">
  import Panel from "#lib/components/ControlPanel.svelte";
  import { getParams } from "#lib/contexts/ol_image_viewer/enhancement_params.svelte.js";
  import {
    AMOUNT_MAX,
    MID_MAX,
    MID_MIN,
    OFF_BELOW,
    sigmoidCurve,
  } from "#lib/contexts/ol_image_viewer/sigmoid.js";

  let { open = false }: { open?: boolean } = $props();

  const { values: v } = getParams();

  // Wide landscape frame. The viewBox is in px-like units so circles stay round.
  const VB_W = 264;
  const VB_H = 118;
  const L = 14;
  const T = 12;
  const W = 238;
  const H = 92;
  const STEPS = 80;
  const HIT = 16;

  const X = (u: number) => L + u * W;
  const Y = (val: number) => T + (1 - val) * H;

  let svg: SVGSVGElement;
  let dragging = $state(false);
  let hovering = $state(false);
  let offset = { u: 0, v: 0 };

  const clamp = (x: number, lo: number, hi: number) =>
    Math.min(hi, Math.max(lo, x));

  const curvePath = $derived.by(() => {
    let d = "";
    for (let i = 0; i <= STEPS; i++) {
      const u = i / STEPS;
      const y = Y(sigmoidCurve(u, v.sigmoidAmount, v.sigmoidMid));
      d += `${i ? "L" : "M"}${X(u).toFixed(2)},${y.toFixed(2)}`;
    }
    return d;
  });

  const handle = $derived({
    x: X(v.sigmoidMid),
    y: Y(v.sigmoidAmount / AMOUNT_MAX),
  });

  const tooltipX = $derived(clamp(handle.x, 75, VB_W - 75));
  const tooltipY = $derived(handle.y > 60 ? handle.y - 20 : handle.y + 24);

  function pointer(e: PointerEvent) {
    const m = svg.getScreenCTM();
    if (!m) return null;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { px: p.x, py: p.y, u: (p.x - L) / W, v: 1 - (p.y - T) / H };
  }

  function apply(u: number, val: number) {
    v.sigmoidMid = clamp(u, MID_MIN, MID_MAX);
    v.sigmoidAmount = clamp(val, 0, 1) * AMOUNT_MAX;
  }

  function down(e: PointerEvent) {
    if (e.button !== 0) return;
    const p = pointer(e);
    if (!p) return;
    svg.setPointerCapture(e.pointerId);
    dragging = true;
    const onHandle = Math.hypot(p.px - handle.x, p.py - handle.y) < HIT;
    offset = onHandle
      ? { u: v.sigmoidMid - p.u, v: v.sigmoidAmount / AMOUNT_MAX - p.v }
      : { u: 0, v: 0 };
    apply(p.u + offset.u, p.v + offset.v);
    e.preventDefault();
  }

  function move(e: PointerEvent) {
    const p = pointer(e);
    if (!p) return;
    if (dragging) apply(p.u + offset.u, p.v + offset.v);
    else hovering = Math.hypot(p.px - handle.x, p.py - handle.y) < HIT;
  }

  const end = () => (dragging = false);

  function key(e: KeyboardEvent) {
    const midStep = e.shiftKey ? 0.05 : 0.01;
    const amountStep = e.shiftKey ? 2 : 0.5;
    if (e.key === "ArrowLeft")
      v.sigmoidMid = clamp(v.sigmoidMid - midStep, MID_MIN, MID_MAX);
    else if (e.key === "ArrowRight")
      v.sigmoidMid = clamp(v.sigmoidMid + midStep, MID_MIN, MID_MAX);
    else if (e.key === "ArrowUp")
      v.sigmoidAmount = clamp(v.sigmoidAmount + amountStep, 0, AMOUNT_MAX);
    else if (e.key === "ArrowDown")
      v.sigmoidAmount = clamp(v.sigmoidAmount - amountStep, 0, AMOUNT_MAX);
    else return;
    e.preventDefault();
  }

  function reset() {
    v.sigmoidAmount = 0;
    v.sigmoidMid = 0.5;
  }
</script>

<Panel title="Sigmoidal" {open}>
  <div class="sigmoid">
    <div class="head">
      <p class="hint">
        Contrast <span class="num contrast-num">
          {v.sigmoidAmount.toFixed(1)}
        </span>
        · Midpoint <span class="num mid-num">{v.sigmoidMid.toFixed(2)}</span>
        <span class="off-label" class:visible={v.sigmoidAmount < OFF_BELOW}>
          · off
        </span>
      </p>
      <button class="reset-btn" type="button" onclick={reset}>Reset</button>
    </div>

    <svg
      bind:this={svg}
      class="plot"
      class:dragging
      viewBox="0 0 {VB_W} {VB_H}"
      role="slider"
      tabindex="0"
      aria-label="Sigmoidal contrast: left and right keys move the midpoint, up and down keys change the contrast"
      aria-valuemin={0}
      aria-valuemax={AMOUNT_MAX}
      aria-valuenow={v.sigmoidAmount}
      aria-valuetext="Contrast {v.sigmoidAmount.toFixed(
        1,
      )}, midpoint {v.sigmoidMid.toFixed(2)}"
      onpointerdown={down}
      onpointermove={move}
      onpointerup={end}
      onpointercancel={end}
      onpointerleave={() => (hovering = false)}
      onlostpointercapture={end}
      onkeydown={key}
    >
      <rect x={L} y={T} width={W} height={H} rx="3" class="well" />

      {#each [0.25, 0.5, 0.75] as t (t)}
        <line class="grid" x1={X(t)} x2={X(t)} y1={T} y2={T + H} />
        <line class="grid" x1={L} x2={L + W} y1={Y(t)} y2={Y(t)} />
      {/each}
      <line class="identity" x1={L} y1={T + H} x2={L + W} y2={T} />
      <path class="curve" d={curvePath} />

      <line class="guide" x1={handle.x} x2={handle.x} y1={T} y2={T + H} />

      <g class="handle-group" aria-hidden="true">
        <circle class="hit" cx={handle.x} cy={handle.y} r={HIT} />
        <circle class="halo" cx={handle.x} cy={handle.y} r="6" />
        <circle class="handle" cx={handle.x} cy={handle.y} r="4" />

        {#if hovering && !dragging}
          <g class="tooltip" transform="translate({tooltipX}, {tooltipY})">
            <rect x="-70" y="-10" width="140" height="20" rx="3" />
            <text x="0" y="0">Sideways: Mid · Up/Down: Contrast</text>
          </g>
        {/if}
      </g>
    </svg>
  </div>
</Panel>

<style>
  .sigmoid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 0.35rem;
    min-width: 0;
  }

  .head {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.25rem 0.5rem;
  }

  .hint {
    min-width: 0;
    margin: 0;
    font-size: var(--text-2xs);
    color: oklch(var(--color-text) / 0.72);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .reset-btn {
    appearance: none;
    padding: var(--size-xs) var(--size-md);
    border: 1px solid oklch(var(--color-secondary) / 0.6);
    border-radius: var(--size-sm);
    background-color: oklch(var(--color-primary-accent));
    color: oklch(var(--color-text));
    font-size: var(--text-2xs);
    font-weight: var(--font-bold);
    cursor: pointer;
  }

  .plot {
    display: block;
    width: 100%;
    height: auto;
    aspect-ratio: 264 / 118;
    color: oklch(var(--color-secondary));
    touch-action: none;
    user-select: none;
    cursor: crosshair;
    outline: none;
    border-radius: var(--size-sm);
    overflow: hidden;
  }

  .plot:focus-visible {
    outline: 2px solid oklch(var(--color-secondary));
    outline-offset: 2px;
  }

  .well {
    fill: oklch(var(--color-primary-accent));
    stroke: oklch(var(--color-secondary) / 0.45);
    stroke-width: 1;
    vector-effect: non-scaling-stroke;
  }

  line,
  path {
    fill: none;
    vector-effect: non-scaling-stroke;
  }

  .grid {
    stroke: oklch(var(--color-secondary) / 0.28);
    stroke-width: 1;
  }

  .identity {
    stroke: oklch(var(--color-text) / 0.4);
    stroke-width: 1;
    stroke-dasharray: 4 4;
  }

  .curve {
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .guide {
    stroke: oklch(var(--color-text) / 0.5);
    stroke-width: 1;
  }

  .handle-group {
    cursor: grab;
  }

  .hit {
    fill: transparent;
  }

  .handle {
    fill: oklch(var(--color-text));
    stroke: oklch(var(--color-primary-accent));
    stroke-width: 2px;
    vector-effect: non-scaling-stroke;
    pointer-events: none;
  }

  .halo {
    fill: none;
    stroke: oklch(var(--color-secondary));
    stroke-width: 1.5px;
    vector-effect: non-scaling-stroke;
    opacity: 0;
    transition: opacity 0.12s;
    pointer-events: none;
  }

  .plot:focus-visible .halo,
  .dragging .halo,
  .handle-group:hover .halo {
    opacity: 0.65;
  }

  .dragging,
  .dragging .handle-group {
    cursor: grabbing;
  }

  .tooltip {
    pointer-events: none;
  }

  .tooltip rect {
    fill: oklch(var(--color-primary));
    stroke: oklch(var(--color-secondary) / 0.6);
    stroke-width: 1px;
    vector-effect: non-scaling-stroke;
  }

  .tooltip text {
    fill: oklch(var(--color-text));
    font-size: 8.5px;
    font-family: inherit;
    text-anchor: middle;
    dominant-baseline: central;
    user-select: none;
  }

  .num {
    display: inline-block;
    font-variant-numeric: tabular-nums;
  }

  .contrast-num {
    width: 4.5ch;
  }

  .mid-num {
    width: 4ch;
  }

  .off-label {
    visibility: hidden;
  }

  .off-label.visible {
    visibility: visible;
  }
</style>
