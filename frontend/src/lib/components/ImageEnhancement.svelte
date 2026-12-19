<script lang="ts">
  import Button from "#lib/components/Button.svelte";
  import CloseButton from "#lib/components/CloseButton.svelte";
  import Panel from "#lib/components/ControlPanel.svelte";
  import BitDepthPanel from "#lib/components/enhancement/BitDepthPanel.svelte";
  import BandsPanel from "#lib/components/enhancement/BandsPanel.svelte";
  import RampSelect from "#lib/components/enhancement/RampSelect.svelte";
  import SliderPanel from "#lib/components/enhancement/SliderPanel.svelte";
  import SigmoidPanel from "#lib/components/enhancement/SigmoidPanel.svelte";
  import StretchPanel from "#lib/components/enhancement/StretchPanel.svelte";
  import ConvolutionPanel from "#lib/components/enhancement/ConvolutionPanel.svelte";
  import { getImageViewerController } from "#lib/contexts/ol_image_viewer/controller.svelte.js";
  import { createEnhancementContexts } from "#lib/contexts/ol_image_viewer/enhancement_params.svelte.js";
  import { DETAIL, TONE } from "#lib/contexts/ol_image_viewer/slider_specs.js";
  import PixelInfo from "./enhancement/PixelInfo.svelte";

  interface Props {
    isOpen: boolean;
  }

  let { isOpen = $bindable() }: Props = $props();

  const controller = getImageViewerController();
  const { params } = createEnhancementContexts(controller);
  const v = params.values;

  // Sync Tone sliders → controller.enhancement → TSL pipeline
  $effect(() => {
    const exp = v.exposure;
    const bri = v.brightness;
    const con = v.contrast;
    const sat = v.saturation;
    const gam = v.gamma;
    controller.enhancement.exposure = exp;
    controller.enhancement.brightness = bri;
    controller.enhancement.contrast = con;
    controller.enhancement.saturation = sat;
    controller.enhancement.gamma = gam;
    controller.applyEnhancement();
  });

  // Sync Detail denoise (Pass A)
  let prevDenoise: number | null = null;
  $effect(() => {
    const bs = controller.bandStretch;
    const d = v.denoise;
    if (!bs) return;
    if (prevDenoise !== null && d !== prevDenoise) {
      bs.denoise = d;
      bs.applyParams("all");
    } else {
      bs.denoise = d;
    }
    prevDenoise = d;
  });

  // Sync Pass B tonal/detail/curve/sigmoid/output/histogram bounds
  let prevTonalKey: string | null = null;
  $effect(() => {
    const bs = controller.bandStretch;
    const key = `${v.sharpen}|${v.stretchMode}|${v.midtone}|${v.curveStrength}|${v.sigmoidAmount}|${v.sigmoidMid}|${v.bitDepth}|${v.dither}|${v.histLo}|${v.histHi}|${v.invert}`;
    if (!bs) return;
    bs.sharpen = v.sharpen;
    bs.curveMode = v.stretchMode;
    bs.midtone = v.midtone;
    bs.curveStrength = v.curveStrength;
    bs.sigmoidAmount = v.sigmoidAmount;
    bs.sigmoidMid = v.sigmoidMid;
    bs.bitDepth = v.bitDepth;
    bs.dither = v.dither;
    bs.histLo = v.histLo;
    bs.histHi = v.histHi;
    bs.invert = v.invert;
    if (prevTonalKey !== null && key !== prevTonalKey) {
      bs.applyParams("tonal");
    }
    prevTonalKey = key;
  });

  // Sync single-band colour ramp LUT
  let prevRampId: string | null = null;
  $effect(() => {
    const bs = controller.bandStretch;
    const rampId = v.rampId;
    if (!bs) return;
    if (prevRampId !== null && rampId !== prevRampId) {
      bs.setRamp(rampId);
    } else if (bs.rampId !== rampId) {
      bs.setRamp(rampId);
    }
    prevRampId = rampId;
  });

  // Sync auto / autoVisible / clip percentiles → BandStretchManager
  let prevAutoKey: string | null = null;
  $effect(() => {
    const bs = controller.bandStretch;
    const auto = v.auto;
    const autoVisible = v.autoVisible;
    const clipLo = v.clipLo;
    const clipHi = v.clipHi;
    if (!bs) return;

    const key = `${auto}|${autoVisible}|${clipLo}|${clipHi}`;
    if (prevAutoKey !== null && key !== prevAutoKey) {
      bs.autoVisible = autoVisible;
      bs.lowPercentile = clipLo;
      bs.highPercentile = Math.max(51, 100 - clipHi);
      bs.locked = !auto;
      if (auto) {
        if (bs.boundsMode === "manual") {
          bs.boundsMode = bs.isComplex ? "sar_db" : "percentile";
        }
        bs.recompute();
      } else {
        bs.applyParams("tonal");
      }
    }
    prevAutoKey = key;
  });

  // Mirror auto-computed bounds from BandStretchManager into slider readouts
  $effect(() => {
    const bs = controller.bandStretch;
    if (!bs || !v.auto) return;
    const b0 = bs.manualBounds[0];
    const b1 = bs.manualBounds[1] ?? b0;
    const b2 = bs.manualBounds[2] ?? b0;
    if (!b0) return;
    v.blackR = b0.min;
    v.whiteR = b0.max;
    v.blackG = b1.min;
    v.whiteG = b1.max;
    v.blackB = b2.min;
    v.whiteB = b2.max;
  });

  // Push manual per-band sliders when auto range is off
  let prevManualKey: string | null = null;
  $effect(() => {
    const bs = controller.bandStretch;
    const key = `${v.blackR}|${v.whiteR}|${v.blackG}|${v.whiteG}|${v.blackB}|${v.whiteB}`;
    if (!bs || v.auto) {
      prevManualKey = key;
      return;
    }
    if (prevManualKey !== null && key !== prevManualKey) {
      bs.manualBounds = [
        { min: v.blackR, max: Math.max(v.whiteR, v.blackR + 1e-4) },
        { min: v.blackG, max: Math.max(v.whiteG, v.blackG + 1e-4) },
        { min: v.blackB, max: Math.max(v.whiteB, v.blackB + 1e-4) },
      ];
      if (!bs.isComplex || bs.boundsMode !== "sar_db") {
        bs.boundsMode = "manual";
      }
      bs.locked = true;
      bs.applyParams("tonal");
    }
    prevManualKey = key;
  });

  // Recompute when sigma multiplier changes in sigma mode
  let prevSigma: number | null = null;
  $effect(() => {
    const bs = controller.bandStretch;
    if (!bs) return;
    const k = bs.sigmaMultiplier;
    if (
      prevSigma !== null &&
      k !== prevSigma &&
      !bs.locked &&
      bs.boundsMode === "sigma"
    ) {
      bs.recompute();
    }
    prevSigma = k;
  });
</script>

<aside class="enhancement-panel">
  <header class="panel-header">
    <CloseButton onclick={() => (isOpen = false)} />
    <span class="panel-title">Image Enhancement</span>
  </header>
  <div class="panel-adjust">
    <PixelInfo open={true} />
    <Panel title="Display" open={true}>
      <label class="invert-toggle">
        <input type="checkbox" bind:checked={v.invert} />
        Invert pixels
      </label>
      {#if controller.bandStretch?.isMonoDisplay}
        <RampSelect bind:rampId={v.rampId} />
      {/if}
    </Panel>
    <BandsPanel open={false} />
    <BitDepthPanel open={false} />
    <SliderPanel title="Tone" specs={TONE} open={true} />
    <SigmoidPanel open={false} />
    <StretchPanel open={true} />
    <SliderPanel title="Detail" specs={DETAIL} open={false} />
    <ConvolutionPanel open={false} />
  </div>
  <footer class="actions-group">
    <Button onclick={() => params.resetAll()}>Reset</Button>
    <Button onclick={() => controller.bandStretch?.applyParams("all")}>
      Apply
    </Button>
    <Button onclick={() => controller.bandStretch?.recompute()}>
      Recompute
    </Button>
  </footer>
</aside>

<style>
  .enhancement-panel {
    display: grid;
    grid-template-rows: auto 1fr auto;
    gap: var(--size-sm);
    height: 100%;
    min-width: 0;
    background-color: oklch(var(--color-primary));
    color: oklch(var(--color-text));
  }

  .panel-header {
    display: flex;
    align-items: center;
    gap: var(--size-lg);
    padding: var(--size-sm) var(--size-md) 0;
  }

  .panel-title {
    font-size: var(--text-sm);
    font-weight: var(--font-bold);
    color: oklch(var(--color-text));
  }

  .panel-adjust {
    padding: 0 var(--size-md);
    overflow-y: auto;
    min-height: 0;
  }

  .actions-group {
    display: flex;
    gap: var(--size-sm);
    padding: 0 var(--size-md) var(--size-md);
    justify-content: space-between;
    padding-top: var(--size-md);
    border-top: 1px solid oklch(var(--color-secondary) / 0.3);
  }

  .invert-toggle {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    font-size: var(--text-xs);
    color: oklch(var(--color-text));
    cursor: pointer;
  }

  .invert-toggle input {
    accent-color: oklch(var(--color-secondary));
    margin: 0;
  }
</style>
