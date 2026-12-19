<script lang="ts">
  import Panel from "#lib/components/ControlPanel.svelte";
  import { getEnhancementViewer } from "#lib/contexts/ol_image_viewer/enhancement_params.svelte.js";

  interface Props {
    open?: boolean;
  }

  let { open = false }: Props = $props();

  const viewer = getEnhancementViewer();
  const bs = $derived(viewer.bs);

  const CHANNELS = [
    { index: 0 as const, label: "Red", dotClass: "dot-r" },
    { index: 1 as const, label: "Green", dotClass: "dot-g" },
    { index: 2 as const, label: "Blue", dotClass: "dot-b" },
  ];

  function handleChange(channel: 0 | 1 | 2, e: Event) {
    const val = Number((e.currentTarget as HTMLSelectElement).value);
    if (!Number.isNaN(val)) {
      void bs?.setBandMapping(channel, val);
    }
  }
</script>

<Panel title="Bands" {open}>
  {#if bs}
    {#each CHANNELS as ch (ch.index)}
      <label class="band-row">
        <span class="band-label">
          <span class="dot {ch.dotClass}" aria-hidden="true"></span>
          {ch.label}
        </span>
        <select
          value={bs.bandMapping[ch.index]}
          disabled={bs.isComplex || bs.bandCount <= 1}
          onchange={(e) => handleChange(ch.index, e)}
        >
          {#each bs.bandLabels as label, idx (idx)}
            <option value={idx}>{label}</option>
          {/each}
        </select>
      </label>
    {/each}

    {#if bs.isComplex}
      <p class="hint">
        Complex SLC imagery uses the I/Q pair for magnitude and dB stretch.
      </p>
    {:else if bs.bandCount <= 1}
      <p class="hint">
        Single-band image — channel mapping is locked to Band 1.
      </p>
    {:else if bs.isMonoDisplay}
      <p class="hint">
        Monochrome — all channels show Band {bs.bandMapping[0] + 1}.
      </p>
    {/if}
  {/if}
</Panel>

<style>
  .band-row {
    display: grid;
    grid-template-columns: 4.5rem minmax(0, 1fr);
    align-items: center;
    gap: 0.45rem;
    font-size: var(--text-xs);
    color: oklch(var(--color-text));
  }

  .band-label {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
  }

  .dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 999px;
    flex-shrink: 0;
  }

  .dot-r {
    background-color: #ef4444;
  }

  .dot-g {
    background-color: #22c55e;
  }

  .dot-b {
    background-color: #3b82f6;
  }

  select {
    width: 100%;
    height: var(--input-height, auto);
    padding: 0 var(--size-sm);
    background-color: oklch(var(--color-primary-accent));
    color: oklch(var(--color-text));
    font-size: var(--text-xs);
    border: 1px solid oklch(var(--color-secondary) / 0.7);
    border-radius: var(--size-sm);
  }

  select:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .hint {
    margin: 0;
    font-size: var(--text-2xs);
    color: oklch(var(--color-text) / 0.72);
    line-height: 1.35;
  }
</style>
