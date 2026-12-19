<script lang="ts">
  import { RAMPS, rampCss } from "#lib/contexts/ol_image_viewer/ramp.js";

  interface Props {
    rampId?: string;
    disabled?: boolean;
  }

  let { rampId = $bindable(RAMPS[0].id), disabled = false }: Props = $props();
</script>

<label class="ramp-field" class:disabled>
  <span class="ramp-label">Colour ramp</span>
  <select class="ramp-select" bind:value={rampId} {disabled}>
    <button type="button" class="ramp-trigger">
      <selectedcontent></selectedcontent>
    </button>

    {#each RAMPS as r (r.id)}
      <option value={r.id} class="ramp-option">
        <span
          class="ramp-swatch"
          aria-hidden="true"
          style:background={rampCss(r)}
        ></span>
        <span class="ramp-name">{r.name}</span>
      </option>
    {/each}
  </select>
</label>

<style>
  .ramp-field {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    font-size: var(--text-xs);
    color: oklch(var(--color-text));
    min-width: 0;
  }

  .ramp-field.disabled {
    opacity: 0.55;
  }

  .ramp-label {
    font-size: var(--text-xs);
    color: oklch(var(--color-text) / 0.85);
  }

  /* Opt into customizable select + popover picker */
  .ramp-select,
  .ramp-select::picker(select) {
    appearance: base-select;
  }

  .ramp-select {
    width: 100%;
    min-width: 0;
    padding: 0.35rem 0.55rem;
    background-color: oklch(var(--color-primary-accent));
    border: 1px solid oklch(var(--color-secondary) / 0.7);
    border-radius: var(--size-sm);
    color: oklch(var(--color-text));
    font-size: var(--text-xs);
    cursor: pointer;
  }

  .ramp-select:disabled {
    cursor: not-allowed;
  }

  .ramp-select:focus-visible {
    outline: 2px solid oklch(var(--color-secondary));
    outline-offset: 1px;
  }

  /* Style both the closed trigger and open options consistently */
  .ramp-select selectedcontent,
  .ramp-option {
    display: flex;
    align-items: center;
    gap: 0.55rem;
    min-width: 0;
  }

  .ramp-trigger {
    appearance: none;
    border: none;
    background: transparent;
    color: inherit;
    padding: 0;
    font: inherit;
    display: flex;
    align-items: center;
    min-width: 0;
  }

  .ramp-select::picker(select) {
    margin-top: 0.25rem;
    padding: 0.25rem;
    border: 1px solid oklch(var(--color-secondary) / 0.7);
    border-radius: var(--size-sm);
    background-color: oklch(var(--color-primary));
    color: oklch(var(--color-text));
    box-shadow: 0 8px 24px rgb(0 0 0 / 0.45);
  }

  .ramp-option {
    padding: 0.35rem 0.5rem;
    border-radius: var(--size-xs);
    cursor: pointer;
    font-size: var(--text-xs);
  }

  .ramp-option:hover,
  .ramp-option:focus-visible {
    background-color: oklch(var(--color-primary-accent));
  }

  .ramp-option:checked {
    font-weight: var(--font-bold);
    background-color: oklch(var(--color-secondary) / 0.16);
  }

  /* Gradient bar */
  .ramp-swatch {
    flex: 0 0 3.75rem;
    height: 0.8rem;
    border-radius: 0.2rem;
    box-shadow: inset 0 0 0 1px oklch(var(--color-text) / 0.25);
  }

  .ramp-name {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
