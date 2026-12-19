<script lang="ts">
  import Slider from "#lib/components/enhancement/EnhancementSlider.svelte";
  import { getParams } from "#lib/contexts/ol_image_viewer/enhancement_params.svelte.js";
  import type { SliderSpec } from "#lib/contexts/ol_image_viewer/slider_specs.js";

  let { specs, disabled = false }: { specs: SliderSpec[]; disabled?: boolean } =
    $props();

  const { values: v } = getParams();
</script>

{#each specs as s (s.key)}
  <Slider
    label={s.label}
    min={s.min}
    max={s.max}
    step={s.step}
    neutral={s.neutral}
    {disabled}
    curve={s.curve}
    bind:value={v[s.key]}
  />
{/each}
