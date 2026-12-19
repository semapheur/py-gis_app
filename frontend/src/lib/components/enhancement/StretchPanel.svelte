<script lang="ts">
  import Panel from "#lib/components/ControlPanel.svelte";
  import ParamSliders from "#lib/components/enhancement/ParamSliders.svelte";
  import Slider from "#lib/components/enhancement/EnhancementSlider.svelte";
  import Switch from "#lib/components/Switch.svelte";
  import {
    getEnhancementViewer,
    getParams,
  } from "#lib/contexts/ol_image_viewer/enhancement_params.svelte.js";
  import {
    BAND_SPECS,
    CLIP,
    CURVES,
    MIDTONE,
    STRENGTH,
  } from "#lib/contexts/ol_image_viewer/slider_specs.js";
  import type { BoundsMode } from "#lib/contexts/ol_image_viewer/stretch_stats.js";

  let { open = true }: { open?: boolean } = $props();

  const params = getParams();
  const viewer = getEnhancementViewer();
  const v = params.values;
  const bs = $derived(viewer.bs);

  const BANDS = ["R", "G", "B"];

  const boundsModeOptions: { label: string; value: BoundsMode }[] = [
    { label: "Percentile clip", value: "percentile" },
    { label: "Linear min / max", value: "linear" },
    { label: "Sigma stretch", value: "sigma" },
    { label: "Histogram EQ (CDF)", value: "histeq" },
    { label: "SAR log dB", value: "sar_db" },
    { label: "Manual per-band", value: "manual" },
  ];

  function setLinked(linked: boolean) {
    v.linked = linked;
    if (linked) params.linkBands();
  }

  function handleBoundsModeChange(e: Event) {
    const mode = (e.currentTarget as HTMLSelectElement).value as BoundsMode;
    if (!bs) return;
    bs.setBoundsMode(mode);
    v.auto = mode !== "manual";
  }

  const boundMinLimit = $derived(
    bs?.isComplex && bs.boundsMode === "sar_db" ? -60 : 0,
  );
  const boundMaxLimit = $derived(
    bs?.isComplex && bs.boundsMode === "sar_db" ? 40 : 0.98,
  );
  const whiteMinLimit = $derived(
    bs?.isComplex && bs.boundsMode === "sar_db" ? -59 : 0.02,
  );
  const whiteMaxLimit = $derived(
    bs?.isComplex && bs.boundsMode === "sar_db" ? 40 : 1,
  );
  const boundStep = $derived(
    bs?.isComplex && bs.boundsMode === "sar_db" ? 0.5 : 0.01,
  );
</script>

<Panel title="Stretch" {open}>
  {#if bs}
    <label class="select">
      Mode
      <select value={bs.boundsMode} onchange={handleBoundsModeChange}>
        {#each boundsModeOptions as opt (opt.value)}
          <option value={opt.value}>{opt.label}</option>
        {/each}
      </select>
    </label>
  {/if}

  <label class="check">
    <input type="checkbox" bind:checked={v.auto} />
    Auto range from image extent
  </label>
  {#if v.auto}
    <label class="check">
      <input type="checkbox" bind:checked={v.autoVisible} />
      Visible area only (follows zoom and pan)
    </label>
    {#if bs?.boundsMode === "sigma"}
      <Slider
        label="Sigma (k)"
        min={0.5}
        max={6}
        step={0.1}
        neutral={2.5}
        bind:value={bs.sigmaMultiplier}
      />
    {:else if bs?.boundsMode !== "linear"}
      <ParamSliders specs={CLIP} />
    {/if}
  {/if}

  {#if bs?.isComplex}
    <div class="switch-row">
      <Switch
        checked={bs.radiometricEnabled}
        label="Radiometric calibration (σ₀)"
        onchange={(checked) => bs?.setRadiometricEnabled(checked)}
      />
    </div>
  {/if}

  <label class="check">
    <input type="checkbox" bind:checked={() => v.linked, setLinked} />
    Link bands
  </label>

  {#if v.linked}
    <Slider
      label="Black"
      disabled={v.auto}
      min={boundMinLimit}
      max={boundMaxLimit}
      step={boundStep}
      neutral={bs?.isComplex && bs.boundsMode === "sar_db" ? -30 : 0}
      bind:value={() => v.blackR, (x) => params.setBoth("black", x)}
    />
    <Slider
      label="White"
      disabled={v.auto}
      min={whiteMinLimit}
      max={whiteMaxLimit}
      step={boundStep}
      neutral={bs?.isComplex && bs.boundsMode === "sar_db" ? 0 : 1}
      bind:value={() => v.whiteR, (x) => params.setBoth("white", x)}
    />
  {:else}
    <ParamSliders specs={BAND_SPECS} disabled={v.auto} />
  {/if}

  <label class="select">
    Curve
    <select bind:value={v.stretchMode}>
      {#each CURVES as c (c.value)}
        <option value={c.value}>{c.label}</option>
      {/each}
    </select>
  </label>
  {#if v.stretchMode === 1}
    <ParamSliders specs={MIDTONE} />
  {:else if v.stretchMode === 2 || v.stretchMode === 3}
    <ParamSliders specs={STRENGTH} />
  {/if}

  {#if viewer.extent}
    {@const visible = v.auto && v.autoVisible && viewer.regionExtent}
    {@const e = visible ? viewer.regionExtent! : viewer.extent}
    <p class="hint">
      {visible ? "Visible extent:" : "Image extent:"}
      {#each BANDS as band, i}
        {i ? " · " : ""}{band} {e.black[i].toFixed(3)}–{e.white[i].toFixed(3)}
      {/each}
    </p>
  {/if}
</Panel>

<style>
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

  .switch-row {
    font-size: var(--text-xs);
  }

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

  .hint {
    margin: 0;
    font-size: var(--text-2xs);
    color: oklch(var(--color-text) / 0.72);
    font-variant-numeric: tabular-nums;
    line-height: 1.35;
  }
</style>
