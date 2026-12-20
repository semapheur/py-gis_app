<script lang="ts">
  import type { PageData } from "./$types";
  import { page } from "$app/state";
  import { browser } from "$app/env";
  import DataGrid from "#lib/components/DataGrid.svelte";
  import type { DataGridColumn, SelectOption } from "#lib/utils/types.js";
  import { capitalize, rsplit } from "#lib/utils/string.ts";
  import { toast } from "#lib/stores/toast.svelte.ts";
  import { decode } from "@msgpack/msgpack";

  let { data }: { data: PageData } = $props();
  const table = $derived(page.params.table);
  const [category, attribute] = $derived(rsplit(table, "_", 1));
  const parentColumn = $derived(
    attribute === "functions" ? "parent" : "function",
  );
  const shortColumn = $derived(
    category === "watercraft" && attribute === "role"
      ? "designator"
      : "short_name",
  );

  async function searchParent(query: string): Promise<SelectOption[]> {
    const response = await fetch(
      `/api/search-equipment-attribute-parent?table=${table}&query=${encodeURIComponent(query)}`,
    );

    if (!response.ok) {
      toast.error("Failed to search parent");
    }

    const buffer = await response.arrayBuffer();
    return decode(buffer) as SelectOption[];
  }

  const columns = $derived.by((): DataGridColumn[] => [
    {
      id: parentColumn,
      header: capitalize(parentColumn),
      sort: true,
      required: attribute === "roles",
      unique: false,
      editor: "autocomplete",
      fetchOptions: searchParent,
      template: (value: SelectOption) => value.label,
      flexgrow: 1,
    },
    {
      id: "name",
      header: "Name",
      sort: true,
      required: true,
      unique: true,
      editor: "text",
      flexgrow: 1,
    },
    {
      id: shortColumn,
      header: capitalize(shortColumn.replaceAll("_", " ")),
      sort: true,
      required: false,
      unique: category === "watercraft" && attribute === "role",
      editor: "text",
      flexgrow: 1,
    },
    {
      id: "description",
      header: "Description",
      required: false,
      editor: "textarea",
      flexgrow: 1,
    },
  ]);

  let insertApi = $derived(`/api/insert-attribute/${table}`);
  let updateApi = $derived(`/api/update-attribute/${table}`);
  let deleteApi = $derived(`/api/delete-attribute/${table}`);
</script>

{#if browser}
  <DataGrid {columns} data={data.data} {insertApi} {updateApi} {deleteApi} />
{/if}
