<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    title: string;
    open?: boolean;
    children: Snippet;
  }

  let { title, open = $bindable(true), children }: Props = $props();
  const bodyId = $props.id();
</script>

<section class="panel" class:collapsed={!open}>
  <h3 class="panel-heading">
    <button
      type="button"
      class="panel-toggle"
      aria-expanded={open}
      aria-controls={bodyId}
      onclick={() => (open = !open)}
    >
      <span class="panel-title">{title}</span>
      <svg
        class="chevron"
        class:rotated={open}
        width="12"
        height="12"
        viewBox="0 0 12 12"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M4 2.5L7.5 6L4 9.5"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </button>
  </h3>
  {#if open}
    <div class="panel-body" id={bodyId}>
      {@render children()}
    </div>
  {/if}
</section>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
    padding: var(--size-sm) 0 var(--size-md);
    border-top: 1px solid oklch(var(--color-secondary) / 0.3);
    min-width: 0;
  }

  .panel.collapsed {
    padding-bottom: var(--size-sm);
    gap: 0;
  }

  .panel-heading {
    margin: 0;
  }

  .panel-toggle {
    appearance: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    padding: 0.25rem 0.15rem;
    border: none;
    border-radius: var(--size-xs);
    background: transparent;
    color: oklch(var(--color-text) / 0.78);
    cursor: pointer;
    text-align: left;
    transition:
      color 0.12s ease,
      background-color 0.12s ease;
  }

  .panel-toggle:hover {
    color: oklch(var(--color-text));
    background-color: oklch(var(--color-primary-accent) / 0.6);
  }

  .panel-toggle:focus-visible {
    outline: 2px solid oklch(var(--color-secondary));
    outline-offset: 1px;
  }

  .panel-title {
    font-size: var(--text-2xs);
    font-weight: var(--font-bold);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .chevron {
    flex-shrink: 0;
    opacity: 0.7;
    transition: transform 0.15s ease;
  }

  .chevron.rotated {
    transform: rotate(90deg);
  }

  .panel-body {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
    min-width: 0;
  }
</style>
