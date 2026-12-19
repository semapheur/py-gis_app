<script lang="ts">
  import { untrack } from "svelte";
  import ImageGrid from "#lib/components/ImageGrid.svelte";
  import ImageSearchExtentForm from "#lib/components/ImageExtentSearchForm.svelte";
  import { type ImageMetadata } from "#lib/utils/types.js";
  import type { DateRange } from "#lib/utils/date.js";
  import type { BBox } from "#lib/utils/geo/bbox.js";

  interface Props {
    initialImages: ImageMetadata[];
    initialDateRange: DateRange;
    initialExtent?: GeoJSON.Polygon | BBox | null;
  }

  const {
    initialImages,
    initialDateRange,
    initialExtent = null,
  }: Props = $props();
  let images = $state<ImageMetadata[]>(untrack(() => initialImages));
  let searchedExtent = $state<GeoJSON.Polygon | BBox | null | undefined>(
    undefined,
  );
  const extent = $derived(
    searchedExtent !== undefined ? searchedExtent : initialExtent,
  );
</script>

<div class="image-extent-search">
  <ImageSearchExtentForm
    {initialDateRange}
    onFetch={(
      fetched: ImageMetadata[],
      fetchedExtent: GeoJSON.Polygon | null,
    ) => {
      images = fetched;
      searchedExtent = fetchedExtent;
    }}
  />
  <ImageGrid {images} {extent} />
</div>

<style>
  .image-extent-search {
    display: flex;
    flex-direction: column;
    gap: var(--size-md);
    height: 100%;
  }
</style>
