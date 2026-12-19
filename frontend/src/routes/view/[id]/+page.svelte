<script lang="ts">
  import { untrack } from "svelte";
  import type { PageData } from "./$types";

  import { setAnnotateState } from "#lib/contexts/annotate.svelte.js";
  import { setImageViewerController } from "#lib/contexts/ol_image_viewer/controller.svelte.js";
  import { setImageViewerState } from "#lib/contexts/ol_image_viewer/state.svelte.js";
  import {
    setEquipmentOptions,
    setImageViewerOptions,
    type EquipmentOptions,
    type ImageViewerOptions,
  } from "#lib/contexts/common.svelte.js";

  import ImageViewer from "#lib/components/ImageViewer.svelte";
  import {
    equipmentAttributeTables,
    type EquipmentAttributeName,
  } from "#lib/schemas/equipment_annotation.js";

  let { data }: { data: PageData } = $props();

  let viewerOptions = $state<ImageViewerOptions>(
    untrack(() => ({
      imageInfo: data.imageInfo,
      radiometricParams: data.radiometricParams,
      annotations: data.annotations,
      areas: data.areas,
    })),
  );

  $effect(() => {
    viewerOptions.imageInfo = data.imageInfo;
    viewerOptions.radiometricParams = data.radiometricParams;
    viewerOptions.annotations = data.annotations;
    viewerOptions.areas = data.areas;
  });

  setImageViewerOptions(viewerOptions);
  setEquipmentOptions(
    Object.fromEntries(
      (Object.keys(equipmentAttributeTables) as EquipmentAttributeName[]).map(
        (key) => [
          key,
          (
            data as unknown as Record<
              EquipmentAttributeName,
              { options: unknown }
            >
          )[key].options,
        ],
      ),
    ) as EquipmentOptions,
  );
  setAnnotateState();
  setImageViewerController();
  setImageViewerState();
</script>

<ImageViewer />
