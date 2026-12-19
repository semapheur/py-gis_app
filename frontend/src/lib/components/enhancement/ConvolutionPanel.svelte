<script lang="ts">
  import Panel from "#lib/components/ControlPanel.svelte";
  import KernelThumbnail from "#lib/components/enhancement/KernelThumbnail.svelte";
  import { getEnhancementViewer } from "#lib/contexts/ol_image_viewer/enhancement_params.svelte.js";
  import {
    CONV_PRESETS,
    KERNEL_SIZES,
    MAX_FILTERS,
    PRESET_GROUPS,
    kernelDivisor,
    kernelSum,
    resizeKernel,
    type ConvSpace,
    type ConvStep,
    type KernelSize,
  } from "#lib/contexts/ol_image_viewer/convolution.js";
  import {
    INTERPOLATION_OPTIONS,
    type Interpolation,
  } from "#lib/contexts/ol_image_viewer/interpolation.js";

  interface Props {
    open?: boolean;
  }

  let { open = false }: Props = $props();

  const viewer = getEnhancementViewer();
  const bs = $derived(viewer.bs);

  let addPresetValue = $state("");
  let editingId = $state<string | null>(null);
  let editorDialog = $state<HTMLDialogElement | null>(null);
  let dialogPresetValue = $state("");

  const editingStep = $derived(
    editingId && bs
      ? (bs.convSteps.find((s) => s.id === editingId) ?? null)
      : null,
  );

  const atLimit = $derived((bs?.convSteps.length ?? 0) >= MAX_FILTERS);

  function fmtNum(n: number): string {
    if (!Number.isFinite(n)) return "0";
    const rounded = Math.round(n * 1000) / 1000;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
  }

  function handleInterpChange(e: Event) {
    const val = (e.currentTarget as HTMLSelectElement).value as Interpolation;
    bs?.setInterpolation(val);
  }

  function handleSpaceChange(e: Event) {
    const val = (e.currentTarget as HTMLSelectElement).value as ConvSpace;
    bs?.setConvSpace(val);
  }

  function handleAddPreset(e: Event) {
    const val = (e.currentTarget as HTMLSelectElement).value;
    if (!val || !bs) return;
    bs.addConvPreset(val);
    addPresetValue = "";
  }

  function openEditor(step: ConvStep) {
    editingId = step.id;
    dialogPresetValue = "";
    if (editorDialog && !editorDialog.open) {
      editorDialog.showModal();
    }
  }

  function closeEditor() {
    if (editorDialog?.open) {
      editorDialog.close();
    }
    editingId = null;
  }

  function handleDialogBackdropClick(e: MouseEvent) {
    if (e.target === editorDialog) closeEditor();
  }

  function handleCellInput(idx: number, e: Event) {
    if (!editingStep || !bs) return;
    const raw = (e.currentTarget as HTMLInputElement).value;
    const parsed = raw === "" || raw === "-" ? 0 : Number(raw);
    if (!Number.isFinite(parsed)) return;
    const next = [...editingStep.weights];
    next[idx] = parsed;
    bs.updateConvStep(editingStep.id, { weights: next });
  }

  function handleSizeChange(e: Event) {
    if (!editingStep || !bs) return;
    const nextSize = Number(
      (e.currentTarget as HTMLSelectElement).value,
    ) as KernelSize;
    if (nextSize === editingStep.size) return;
    const resized = resizeKernel(
      editingStep.weights,
      editingStep.size,
      nextSize,
    );
    bs.updateConvStep(editingStep.id, { size: nextSize, weights: resized });
  }

  function handleLoadPresetIntoEditor(e: Event) {
    if (!editingStep || !bs) return;
    const presetId = (e.currentTarget as HTMLSelectElement).value;
    if (!presetId) return;
    const preset = CONV_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    bs.updateConvStep(editingStep.id, {
      name: preset.name,
      size: preset.size,
      weights: [...preset.weights],
      normalise: preset.normalise,
      bias: preset.bias,
      amount: preset.amount,
      abs: preset.abs,
    });
    dialogPresetValue = "";
  }
</script>

<Panel title="Convolution" {open}>
  {#if bs}
    <label class="select">
      Resample
      <select value={bs.interpolation} onchange={handleInterpChange}>
        {#each INTERPOLATION_OPTIONS as opt (opt.value)}
          <option value={opt.value}>{opt.label}</option>
        {/each}
      </select>
    </label>

    <label class="select">
      Apply in
      <select value={bs.convSpace} onchange={handleSpaceChange}>
        <option value="srgb">Display (sRGB)</option>
        <option value="linear">Linear light</option>
      </select>
    </label>

    <div class="add-row">
      <select
        value={addPresetValue}
        disabled={atLimit}
        aria-label="Add convolution preset"
        onchange={handleAddPreset}
      >
        <option value="">Add preset…</option>
        {#each PRESET_GROUPS as grp (grp.label)}
          <optgroup label={grp.label}>
            {#each grp.presets as p (p.id)}
              <option value={p.id}>{p.name}</option>
            {/each}
          </optgroup>
        {/each}
      </select>
      <button
        type="button"
        class="btn"
        disabled={atLimit}
        onclick={() => bs?.addCustomConvStep(3)}
      >
        Add custom
      </button>
    </div>

    <div class="stack-meta">
      <span>Stack ({bs.convSteps.length}/{MAX_FILTERS})</span>
      {#if atLimit}
        <span class="limit-note">Max filters reached</span>
      {/if}
    </div>

    {#if bs.convSteps.length > 0}
      <div class="conv-list">
        {#each bs.convSteps as step, idx (step.id)}
          {@const sum = kernelSum(step.weights)}
          {@const div = kernelDivisor(step.weights, step.normalise)}
          <article class="conv-card" class:disabled={!step.enabled}>
            <header class="card-head">
              <label class="enable-toggle">
                <input
                  type="checkbox"
                  checked={step.enabled}
                  onchange={(e) =>
                    bs?.toggleConvStep(
                      step.id,
                      (e.currentTarget as HTMLInputElement).checked,
                    )}
                />
                <span class="card-name" title={step.name}>{step.name}</span>
              </label>

              <div class="card-actions">
                <button
                  type="button"
                  class="icon-btn"
                  title="Move up"
                  aria-label="Move filter up"
                  disabled={idx === 0}
                  onclick={() => bs?.moveConvStep(step.id, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  class="icon-btn"
                  title="Move down"
                  aria-label="Move filter down"
                  disabled={idx === bs.convSteps.length - 1}
                  onclick={() => bs?.moveConvStep(step.id, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  class="icon-btn"
                  title="Duplicate filter"
                  aria-label="Duplicate filter"
                  disabled={atLimit}
                  onclick={() => bs?.duplicateConvStep(step.id)}
                >
                  ⧉
                </button>
                <button
                  type="button"
                  class="icon-btn danger"
                  title="Remove filter"
                  aria-label="Remove filter"
                  onclick={() => {
                    if (editingId === step.id) closeEditor();
                    bs?.removeConvStep(step.id);
                  }}
                >
                  ✕
                </button>
              </div>
            </header>

            <div class="card-summary-row">
              <button
                type="button"
                class="thumb-btn"
                title="Edit kernel matrix"
                onclick={() => openEditor(step)}
              >
                <KernelThumbnail size={step.size} weights={step.weights} />
              </button>

              <div class="summary-info">
                <div class="summary-line">
                  <span>{step.size}×{step.size}</span>
                  <span>sum {fmtNum(sum)}</span>
                  {#if step.normalise}
                    <span>÷ {fmtNum(div)}</span>
                  {/if}
                  {#if step.abs}
                    <span class="tag">|abs|</span>
                  {/if}
                </div>
                <button
                  type="button"
                  class="link-btn"
                  onclick={() => openEditor(step)}
                >
                  Edit kernel…
                </button>
              </div>
            </div>

            <div class="conv-sliders">
              <label class="mini-slider">
                <span>Bias</span>
                <input
                  type="range"
                  min="-1"
                  max="1"
                  step="0.02"
                  value={step.bias}
                  ondblclick={() => bs?.updateConvStep(step.id, { bias: 0 })}
                  oninput={(e) =>
                    bs?.updateConvStep(step.id, {
                      bias: Number((e.currentTarget as HTMLInputElement).value),
                    })}
                />
                <output>{step.bias.toFixed(2)}</output>
              </label>
              <label class="mini-slider">
                <span>Amount</span>
                <input
                  type="range"
                  min="0"
                  max="2"
                  step="0.05"
                  value={step.amount}
                  ondblclick={() => bs?.updateConvStep(step.id, { amount: 1 })}
                  oninput={(e) =>
                    bs?.updateConvStep(step.id, {
                      amount: Number(
                        (e.currentTarget as HTMLInputElement).value,
                      ),
                    })}
                />
                <output>{step.amount.toFixed(2)}</output>
              </label>
            </div>
          </article>
        {/each}
      </div>
    {:else}
      <p class="empty-hint">
        No active filters. Choose a preset or add a custom kernel.
      </p>
    {/if}
  {/if}
</Panel>

<dialog
  bind:this={editorDialog}
  class="kernel-dialog"
  onclick={handleDialogBackdropClick}
  onclose={() => (editingId = null)}
>
  {#if editingStep && bs}
    {@const sum = kernelSum(editingStep.weights)}
    {@const div = kernelDivisor(editingStep.weights, editingStep.normalise)}
    <div class="dialog-inner">
      <header class="dialog-head">
        <h4>Edit Kernel — {editingStep.name}</h4>
        <span class="dialog-stats">
          sum {fmtNum(sum)}
          {#if editingStep.normalise}· ÷ {fmtNum(div)}{/if}
        </span>
      </header>

      <div class="dialog-controls">
        <label class="select">
          Size
          <select value={editingStep.size} onchange={handleSizeChange}>
            {#each KERNEL_SIZES as sz (sz)}
              <option value={sz}>{sz}×{sz}</option>
            {/each}
          </select>
        </label>

        <label class="select">
          Preset
          <select
            value={dialogPresetValue}
            onchange={handleLoadPresetIntoEditor}
          >
            <option value="">Load preset…</option>
            {#each PRESET_GROUPS as grp (grp.label)}
              <optgroup label={grp.label}>
                {#each grp.presets as p (p.id)}
                  <option value={p.id}>{p.name}</option>
                {/each}
              </optgroup>
            {/each}
          </select>
        </label>
      </div>

      <div
        class="matrix-grid"
        style:grid-template-columns="repeat({editingStep.size}, minmax(3rem,
        1fr))"
      >
        {#each editingStep.weights as w, idx (idx)}
          <input
            type="number"
            step="0.25"
            class="cell-input"
            aria-label="Kernel row {Math.floor(idx / editingStep.size) +
              1} column {(idx % editingStep.size) + 1}"
            value={Number(w.toFixed(4))}
            oninput={(e) => handleCellInput(idx, e)}
          />
        {/each}
      </div>

      <div class="dialog-flags">
        <label class="check">
          <input
            type="checkbox"
            checked={editingStep.normalise}
            onchange={(e) =>
              bs?.updateConvStep(editingStep.id, {
                normalise: (e.currentTarget as HTMLInputElement).checked,
              })}
          />
          Normalise (divide by sum when non-zero)
        </label>
        <label class="check">
          <input
            type="checkbox"
            checked={editingStep.abs}
            onchange={(e) =>
              bs?.updateConvStep(editingStep.id, {
                abs: (e.currentTarget as HTMLInputElement).checked,
              })}
          />
          Absolute value
        </label>
      </div>

      <footer class="dialog-footer">
        <button type="button" class="btn primary" onclick={closeEditor}>
          Done
        </button>
      </footer>
    </div>
  {/if}
</dialog>

<style>
  .select {
    display: grid;
    grid-template-columns: 4.5rem minmax(0, 1fr);
    align-items: center;
    gap: 0.45rem;
    font-size: var(--text-xs);
    color: oklch(var(--color-text));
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
    opacity: 0.5;
    cursor: not-allowed;
  }

  .add-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 0.35rem;
    align-items: center;
  }

  .btn {
    appearance: none;
    height: var(--input-height, auto);
    padding: 0.25rem 0.55rem;
    border-radius: var(--size-sm);
    border: 1px solid oklch(var(--color-secondary) / 0.65);
    background-color: oklch(var(--color-primary-accent));
    color: oklch(var(--color-text));
    font-size: var(--text-2xs);
    font-weight: var(--font-bold);
    white-space: nowrap;
    cursor: pointer;
  }

  .btn:hover:not(:disabled) {
    border-color: oklch(var(--color-secondary));
  }

  .btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .btn.primary {
    background-color: oklch(var(--color-secondary));
    color: oklch(var(--color-primary));
    border-color: oklch(var(--color-secondary));
  }

  .stack-meta {
    display: flex;
    justify-content: space-between;
    font-size: var(--text-2xs);
    color: oklch(var(--color-text) / 0.65);
  }

  .limit-note {
    color: oklch(var(--color-negative));
  }

  .conv-list {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .conv-card {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    padding: var(--size-sm);
    border-radius: var(--size-sm);
    background-color: oklch(var(--color-primary-accent));
    border: 1px solid oklch(var(--color-secondary) / 0.28);
  }

  .conv-card.disabled {
    opacity: 0.6;
  }

  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.35rem;
    min-width: 0;
  }

  .enable-toggle {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-width: 0;
    cursor: pointer;
  }

  .enable-toggle input {
    accent-color: oklch(var(--color-secondary));
    margin: 0;
    flex-shrink: 0;
  }

  .card-name {
    font-size: var(--text-xs);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .card-actions {
    display: inline-flex;
    align-items: center;
    gap: 0.15rem;
    flex-shrink: 0;
  }

  .icon-btn {
    appearance: none;
    width: 1.35rem;
    height: 1.35rem;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid oklch(var(--color-secondary) / 0.35);
    border-radius: var(--size-xs);
    background-color: oklch(var(--color-primary));
    color: oklch(var(--color-text) / 0.85);
    font-size: 0.7rem;
    cursor: pointer;
  }

  .icon-btn:hover:not(:disabled) {
    border-color: oklch(var(--color-secondary));
    color: oklch(var(--color-text));
  }

  .icon-btn.danger:hover:not(:disabled) {
    border-color: oklch(var(--color-negative));
    color: oklch(var(--color-negative));
  }

  .icon-btn:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }

  .card-summary-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .thumb-btn {
    appearance: none;
    padding: 0;
    border: none;
    background: transparent;
    cursor: pointer;
    border-radius: 3px;
  }

  .thumb-btn:focus-visible {
    outline: 2px solid oklch(var(--color-secondary));
    outline-offset: 2px;
  }

  .summary-info {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.15rem;
    min-width: 0;
  }

  .summary-line {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
    font-size: var(--text-2xs);
    color: oklch(var(--color-text) / 0.72);
    font-variant-numeric: tabular-nums;
  }

  .tag {
    color: oklch(var(--color-secondary));
    font-weight: 600;
  }

  .link-btn {
    appearance: none;
    padding: 0;
    border: none;
    background: transparent;
    color: oklch(var(--color-secondary));
    font-size: var(--text-2xs);
    cursor: pointer;
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .conv-sliders {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }

  .mini-slider {
    display: grid;
    grid-template-columns: 3.5rem minmax(0, 1fr) 2.5rem;
    align-items: center;
    gap: 0.35rem;
    font-size: var(--text-2xs);
    color: oklch(var(--color-text) / 0.85);
  }

  .mini-slider output {
    text-align: right;
    font-variant-numeric: tabular-nums;
    color: oklch(var(--color-text) / 0.68);
  }

  .mini-slider input {
    width: 100%;
    min-width: 0;
    accent-color: oklch(var(--color-secondary));
  }

  .empty-hint {
    margin: 0;
    font-size: var(--text-2xs);
    color: oklch(var(--color-text) / 0.65);
    line-height: 1.35;
  }

  /* Native modal kernel matrix editor */
  .kernel-dialog {
    padding: 0;
    border: 1px solid oklch(var(--color-secondary) / 0.55);
    border-radius: var(--size-sm);
    background-color: oklch(var(--color-primary));
    color: oklch(var(--color-text));
    box-shadow: 0 12px 36px rgb(0 0 0 / 0.55);
    max-width: min(92vw, 32rem);
    width: fit-content;
  }

  .kernel-dialog::backdrop {
    background-color: rgb(0 0 0 / 0.55);
  }

  .dialog-inner {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding: var(--size-lg);
  }

  .dialog-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
  }

  .dialog-head h4 {
    margin: 0;
    font-size: var(--text-sm);
    font-weight: var(--font-bold);
  }

  .dialog-stats {
    font-size: var(--text-2xs);
    color: oklch(var(--color-text) / 0.72);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .dialog-controls {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.6rem;
  }

  .matrix-grid {
    display: grid;
    gap: 0.3rem;
    padding: var(--size-sm);
    border-radius: var(--size-xs);
    background-color: oklch(var(--color-primary-accent));
    border: 1px solid oklch(var(--color-secondary) / 0.3);
    overflow-x: auto;
  }

  .cell-input {
    width: 100%;
    min-width: 2.75rem;
    padding: 0.28rem 0.2rem;
    text-align: center;
    font-size: var(--text-xs);
    font-variant-numeric: tabular-nums;
    background-color: oklch(var(--color-primary));
    color: oklch(var(--color-text));
    border: 1px solid oklch(var(--color-secondary) / 0.45);
    border-radius: var(--size-xs);
  }

  .cell-input:focus-visible {
    outline: 2px solid oklch(var(--color-secondary));
    outline-offset: 0;
  }

  .dialog-flags {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .check {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    font-size: var(--text-xs);
    color: oklch(var(--color-text));
    cursor: pointer;
  }

  .check input {
    accent-color: oklch(var(--color-secondary));
    margin: 0;
  }

  .dialog-footer {
    display: flex;
    justify-content: flex-end;
    padding-top: 0.25rem;
    border-top: 1px solid oklch(var(--color-secondary) / 0.25);
  }
</style>
