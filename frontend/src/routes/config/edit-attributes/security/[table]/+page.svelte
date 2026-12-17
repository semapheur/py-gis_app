<script lang="ts">
  import type { PageData } from "./$types";
  import { page } from "$app/state";
  import { browser } from "$app/env";
  import DataGrid from "#lib/components/DataGrid.svelte";
  import type { SelectOption } from "#lib/utils/types.js";
  import { toast } from "#lib/stores/toast.svelte.js";
  import { decode } from "@msgpack/msgpack";

  let { data }: { data: PageData } = $props();
  let table = $derived(page.params.table);

  async function searchPartner(query: string): Promise<SelectOption[]> {
    const response = await fetch(
      `/api/search-partner-country?query=${encodeURIComponent(query)}`,
    );

    if (!response.ok) {
      toast.error("Failed to search partner");
    }

    const buffer = await response.arrayBuffer();
    return decode(buffer) as SelectOption[];
  }

  function formatMembers(value: SelectOption[]) {
    return value.map((item) => item.label).join(", ");
  }

  const commonColumns = {
    name: {
      id: "name",
      header: "Name",
      nullable: false,
      unique: true,
      editor: "text",
      flexgrow: 1,
    },
    short_name: {
      id: "short_name",
      header: "Short name",
      nullable: false,
      unique: true,
      editor: "text",
      flexgrow: 1,
    },
    ordering: {
      id: "ordering",
      header: "Ordering",
      nullable: true,
      editor: "number",
      flexgrow: 1,
    },
  };

  let columns = $derived.by(() => {
    if (table === undefined) return [];

    const tableColumns = {
      classification: [
        commonColumns.name,
        commonColumns.short_name,
        {
          id: "level",
          header: "Level",
          nullable: false,
          unique: true,
          editor: "number",
          flexgrow: 1,
        },
        commonColumns.ordering,
      ],
      keyword: [
        commonColumns.name,
        commonColumns.short_name,
        commonColumns.ordering,
      ],
      partner: [
        commonColumns.name,
        commonColumns.short_name,
        {
          id: "type",
          header: "Type", // Note: check if header should be "Type" instead
          nullable: false,
          unique: false,
          editor: "select",
          selectOptions: ["Country", "Group"],
          flexgrow: 1,
        },
        {
          id: "members",
          header: "Members",
          nullable: false,
          unique: true,
          editor: "multi-autocomplete",
          fetchOptions: searchPartner,
          template: (value: SelectOption[]) => formatMembers(value),
          flexgrow: 1,
        },
      ],
    };

    return tableColumns[table] ?? [];
  });

  let insertApi = $derived(`/api/insert-security/${table}`);
  let updateApi = $derived(`/api/update-security/${table}`);
  let deleteApi = $derived(`/api/delete-security/${table}`);
</script>

{#if browser}
  <DataGrid {columns} data={data.data} {insertApi} {updateApi} {deleteApi} />
{/if}
