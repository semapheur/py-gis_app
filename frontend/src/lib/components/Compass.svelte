<script lang="ts">
  import { getImageViewerController } from "#lib/contexts/ol_image_viewer/controller.svelte.js";

  const imageViewer = getImageViewerController();

  let dialEl = $state<HTMLButtonElement | null>(null);
  let dragging = $state(false);
  let startAngle = 0;
  let startRotation = 0;

  const rotationDeg = $derived((imageViewer.rotation * 180) / Math.PI);
  const headingDeg = $derived(((-rotationDeg % 360) + 360) % 360);
  const hasAzimuth = $derived(imageViewer.azimuthAngle !== null);

  function angleFromCenter(e: PointerEvent): number {
    if (!dialEl) return 0;
    const rect = dialEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    return Math.atan2(e.clientY - cy, e.clientX - cx);
  }

  function handlePointerDown(e: PointerEvent) {
    if (e.button !== 0 || !dialEl) return;
    dialEl.setPointerCapture(e.pointerId);
    dragging = true;
    startAngle = angleFromCenter(e);
    startRotation = imageViewer.rotation;
    e.preventDefault();
  }

  function handlePointerMove(e: PointerEvent) {
    if (!dragging) return;
    const delta = angleFromCenter(e) - startAngle;
    imageViewer.setRotation(startRotation + delta, false);
  }

  function handlePointerUp(e: PointerEvent) {
    if (!dragging) return;
    dragging = false;
    if (dialEl?.hasPointerCapture(e.pointerId)) {
      dialEl.releasePointerCapture(e.pointerId);
    }
  }

  function handleDialKeyDown(e: KeyboardEvent) {
    const step = (e.shiftKey ? 15 : 5) * (Math.PI / 180);
    if (e.key === "ArrowLeft") {
      imageViewer.setRotation(imageViewer.rotation - step, false);
      e.preventDefault();
    } else if (e.key === "ArrowRight") {
      imageViewer.setRotation(imageViewer.rotation + step, false);
      e.preventDefault();
    } else if (e.key === "Home" || e.key.toLowerCase() === "n") {
      imageViewer.rotateNorth();
      e.preventDefault();
    }
  }
</script>

<div
  class="compass-widget"
  class:dragging
  role="group"
  aria-label="Map orientation compass"
>
  <button
    bind:this={dialEl}
    type="button"
    class="dial"
    class:dragging
    title="Drag to rotate (or hold AltGr and drag on the image)"
    aria-label="Compass dial, heading {Math.round(
      headingDeg,
    )} degrees. Drag or use arrow keys to rotate."
    onpointerdown={handlePointerDown}
    onpointermove={handlePointerMove}
    onpointerup={handlePointerUp}
    onpointercancel={handlePointerUp}
    onlostpointercapture={() => (dragging = false)}
    onkeydown={handleDialKeyDown}
    ondblclick={() => imageViewer.rotateNorth()}
  >
    <svg
      viewBox="0 0 64 64"
      class="dial-svg"
      style:transform="rotate({rotationDeg}deg)"
      aria-hidden="true"
    >
      <circle cx="32" cy="32" r="29" class="ring" />
      <!-- Cardinal tick marks -->
      <line x1="32" y1="5" x2="32" y2="10" class="tick-n" />
      <line x1="59" y1="32" x2="54" y2="32" class="tick" />
      <line x1="32" y1="59" x2="32" y2="54" class="tick" />
      <line x1="5" y1="32" x2="10" y2="32" class="tick" />

      <!-- North / South needle -->
      <polygon points="32,12 36.5,32 27.5,32" class="needle-north" />
      <polygon points="32,52 36.5,32 27.5,32" class="needle-south" />
      <circle cx="32" cy="32" r="2.2" class="pivot" />

      <text x="32" y="21" class="north-label">N</text>
    </svg>
  </button>

  <div class="compass-actions">
    <button
      type="button"
      class="action-btn"
      title="Rotate North up"
      onclick={() => imageViewer.rotateNorth()}
    >
      N
    </button>

    {#if imageViewer.isSar}
      <button
        type="button"
        class="action-btn"
        disabled={!hasAzimuth}
        title={hasAzimuth
          ? `Rotate radar shadows down (azimuth ${Math.round(imageViewer.azimuthAngle ?? 0)}°)`
          : "Look azimuth unavailable for this SAR image"}
        onclick={() => imageViewer.rotateShadowsDown()}
      >
        <svg
          width="11"
          height="11"
          viewBox="0 0 12 12"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M6 2V9.5M6 9.5L3 6.5M6 9.5L9 6.5"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <span>Shadows</span>
      </button>
    {:else}
      <button
        type="button"
        class="action-btn"
        disabled={!hasAzimuth}
        title={hasAzimuth
          ? `Rotate image up along look azimuth (${Math.round(imageViewer.azimuthAngle ?? 0)}°)`
          : "Look azimuth unavailable for this image"}
        onclick={() => imageViewer.rotateLookAzimuthUp()}
      >
        <svg
          width="11"
          height="11"
          viewBox="0 0 12 12"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M6 10V2.5M6 2.5L3 5.5M6 2.5L9 5.5"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <span>Up</span>
      </button>
    {/if}
  </div>
</div>

<style>
  .compass-widget {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.3rem;
    padding: 0.4rem;
    border-radius: var(--size-sm);
    background-color: transparent;
    border: 1px solid transparent;
    user-select: none;
    transition:
      background-color 0.18s ease,
      border-color 0.18s ease,
      backdrop-filter 0.18s ease;
  }

  .compass-widget:hover,
  .compass-widget:focus-within,
  .compass-widget.dragging {
    background-color: oklch(var(--color-primary) / 0.5);
    border-color: oklch(var(--color-secondary) / 0.38);
    backdrop-filter: blur(var(--blur-sm));
  }

  .dial {
    appearance: none;
    width: 3.6rem;
    height: 3.6rem;
    padding: 0;
    border: none;
    border-radius: 999px;
    background: transparent;
    cursor: grab;
    touch-action: none;
    display: flex;
    align-items: center;
    justify-content: center;
    opacity: 0.55;
    transition:
      background-color 0.18s ease,
      opacity 0.18s ease,
      box-shadow 0.12s ease;
  }

  .compass-widget:hover .dial,
  .compass-widget:focus-within .dial,
  .compass-widget.dragging .dial {
    background: oklch(var(--color-primary-accent));
    opacity: 1;
  }

  .dial:hover {
    box-shadow: 0 0 0 1px oklch(var(--color-secondary) / 0.7);
  }

  .dial:focus-visible {
    outline: 2px solid oklch(var(--color-secondary));
    outline-offset: 2px;
  }

  .dial.dragging {
    cursor: grabbing;
  }

  .dial-svg {
    width: 100%;
    height: 100%;
    display: block;
    pointer-events: none;
  }

  .ring,
  .tick,
  .tick-n,
  .north-label {
    opacity: 0;
    transition: opacity 0.18s ease;
  }

  .compass-widget:hover .ring,
  .compass-widget:hover .tick,
  .compass-widget:hover .tick-n,
  .compass-widget:hover .north-label,
  .compass-widget:focus-within .ring,
  .compass-widget:focus-within .tick,
  .compass-widget:focus-within .tick-n,
  .compass-widget:focus-within .north-label,
  .compass-widget.dragging .ring,
  .compass-widget.dragging .tick,
  .compass-widget.dragging .tick-n,
  .compass-widget.dragging .north-label {
    opacity: 1;
  }

  .ring {
    fill: none;
    stroke: oklch(var(--color-secondary) / 0.42);
    stroke-width: 1.5;
  }

  .tick {
    stroke: oklch(var(--color-text) / 0.42);
    stroke-width: 1.5;
    stroke-linecap: round;
  }

  .tick-n {
    stroke: oklch(var(--color-negative));
    stroke-width: 2;
    stroke-linecap: round;
  }

  .needle-north {
    fill: oklch(var(--color-negative));
  }

  .needle-south {
    fill: oklch(var(--color-text) / 0.42);
  }

  .pivot {
    fill: oklch(var(--color-text));
  }

  .north-label {
    fill: oklch(var(--color-text));
    font-size: 7.5px;
    font-weight: 700;
    text-anchor: middle;
    dominant-baseline: middle;
    paint-order: stroke;
    stroke: oklch(var(--color-primary-accent));
    stroke-width: 2.2px;
  }

  .compass-actions {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.18s ease;
  }

  .compass-widget:hover .compass-actions,
  .compass-widget:focus-within .compass-actions,
  .compass-widget.dragging .compass-actions {
    opacity: 1;
    pointer-events: auto;
  }

  .action-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
    padding: 0.2rem 0.42rem;
    border-radius: var(--size-xs);
    border: 1px solid oklch(var(--color-secondary) / 0.45);
    background-color: oklch(var(--color-primary-accent));
    color: oklch(var(--color-text));
    font-size: var(--text-2xs);
    font-weight: var(--font-bold);
    line-height: 1;
    cursor: pointer;
    transition:
      border-color 0.12s ease,
      background-color 0.12s ease;
  }

  .action-btn:hover:not(:disabled) {
    border-color: oklch(var(--color-secondary));
    background-color: oklch(var(--color-secondary) / 0.18);
  }

  .action-btn:focus-visible {
    outline: 2px solid oklch(var(--color-secondary));
    outline-offset: 1px;
  }

  .action-btn:disabled {
    opacity: 0.42;
    cursor: not-allowed;
  }
</style>
