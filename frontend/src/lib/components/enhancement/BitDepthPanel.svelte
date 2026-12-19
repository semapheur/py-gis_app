<script lang="ts">
  import Panel from "#lib/components/ControlPanel.svelte";
  import ParamSliders from "#lib/components/enhancement/ParamSliders.svelte";
  import {
    getEnhancementViewer,
    getParams,
  } from "#lib/contexts/ol_image_viewer/enhancement_params.svelte.js";
  import { BIT_DEPTH } from "#lib/contexts/ol_image_viewer/slider_specs.js";

  let { open = false }: { open?: boolean } = $props();

  const viewer = getEnhancementViewer();
  const { values: v } = getParams();

  // With float32 storage 16 bits is a real setting; with half-float it means "off".
  const offAt = $derived(viewer.deep ? 17 : 16);
  const levels = $derived(2 ** v.bitDepth);
</script>

<Panel title="Bit depth" {open}>
  {#if viewer.sourceInfo}
    <p class="hint">{viewer.sourceInfo}</p>
  {/if}
  {#if viewer.bs?.error}
    <p class="error-note">{viewer.bs.error}</p>
  {/if}
  <ParamSliders specs={BIT_DEPTH} />
  <p class="hint">
    {#if v.bitDepth >= offAt}
      Full precision
    {:else}
      {levels.toLocaleString()} levels per channel
    {/if}
    {#if v.bitDepth > 8}· the screen still displays 8 bits{/if}
  </p>
</Panel>

<style>
  .hint {
    margin: 0;
    font-size: var(--text-2xs);
    color: oklch(var(--color-text) / 0.72);
    line-height: 1.35;
  }

  .error-note {
    margin: 0;
    font-size: var(--text-2xs);
    padding: 0.35rem 0.5rem;
    border-radius: var(--size-sm);
    background-color: oklch(var(--color-primary-accent));
    border: 1px solid oklch(var(--color-negative) / 0.7);
    color: oklch(var(--color-text));
  }
</style>
