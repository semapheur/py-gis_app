<script lang="ts">
  import { type ImageMetadata } from "#lib/utils/types.js";
  import { type BBox } from "#lib/utils/geo/bbox.js";
  import ImageCard from "#lib/components/ImageCard.svelte";

  interface Props {
    images?: ImageMetadata[];
    extent?: GeoJSON.Polygon | BBox | null;
    onHoverImage?: (image: ImageMetadata | null) => void;
  }

  const { images = [], extent = null, onHoverImage }: Props = $props();
</script>

{#if images.length === 0}
  <p>No images found</p>
{:else}
  <div class="image-grid">
    {#each images as image}
      <ImageCard {image} {extent} {onHoverImage} />
    {/each}
  </div>
{/if}

<style>
  .image-grid {
    width: 100%;
    height: 100%;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr));
    grid-auto-rows: min-content;
    gap: var(--size-lg);
    overflow-y: auto;
  }
</style>
