<script lang="ts">
  import Panel from "#lib/components/ControlPanel.svelte";
  import ParamSliders from "#lib/components/enhancement/ParamSliders.svelte";
  import type { SliderSpec } from "#lib/contexts/ol_image_viewer/slider_specs.js";

  let {
    title,
    specs,
    open = true,
  }: { title: string; specs: SliderSpec[]; open?: boolean } = $props();
</script>

<Panel {title} {open}>
  <ParamSliders {specs} />
</Panel>
