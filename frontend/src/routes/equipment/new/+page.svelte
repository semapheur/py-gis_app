<script lang="ts">
  import type { PageData } from "./$types";
  import Button from "#lib/components/Button.svelte";
  import Input from "#lib/components/Input.svelte";
  import MultiAutocomplete from "#lib/components/MultiAutocomplete.svelte";
  import MultiSelect from "#lib/components/MultiSelect.svelte";
  import Select from "#lib/components/Select.svelte";
  import UnitInput from "#lib/components/UnitInput.svelte";
  import { toast } from "#lib/stores/toast.svelte.js";
  import type {
    ClassificationId,
    ReferenceId,
    ReleasabilityId,
    SecurityKeywordId,
  } from "#lib/utils/brand.js";
  import type { SelectOption, UnitOption } from "#lib/utils/types.js";
  import { decode } from "@msgpack/msgpack";

  interface DesignationRow {
    designation_short: string;
    designation_long: string;
    designationType: (typeof designationTypes)[number]["value"];
    script: (typeof scriptOptions)[number]["value"];
    reference: SelectOption<ReferenceId> | null;
    classification: SelectOption<ClassificationId>;
    keyword: SelectOption<SecurityKeywordId>[] | null;
    releasability: SelectOption<ReleasabilityId>[] | null;
  }

  interface DimensionRow {
    meters: number | null;
    displayValue: number | null;
    unit: string;
    dimensionType: (typeof dimensionTypes)[number]["value"];
    classification: string;
    keyword: SelectOption<SecurityKeywordId>[] | null;
    releasability: SelectOption<ReleasabilityId>[] | null;
  }

  const equipmentCategory = [
    { label: "Ground vehicle", value: "ground_vehicle" },
    { label: "Watercraft", value: "watercraft" },
    { label: "Aircraft", value: "watercraft" },
  ];

  const equipmentFunction = {
    ground_vehicle: [
      { label: "Passenger car", value: "passenger_car" },
      { label: "Main battle tank", value: "main_battle_tank" },
      { label: "Howitzer", value: "howitzer" },
      { label: "Field gun", value: "field_gun" },
      { label: "Multiple rocket launcher", value: "multiple_rocket_launcher" },
      { label: "Cargo truck", value: "cargo_truck" },
    ],
  };

  const designationTypes = [
    { label: "Serial name", value: "serial_name" },
    { label: "Native nickname", value: "native_nickname" },
    { label: "Index name", value: "index_name" },
    { label: "NATO code", value: "nato_code" },
    { label: "NATO nickname", value: "nato_nickname" },
  ] as const;

  const scriptOptions = [
    { label: "Latin", value: "latin" },
    { label: "Cyrillic", value: "cyrillic" },
  ] as const;

  const dimensionTypes = [
    { label: "Hull length", value: "length_hull" },
    { label: "Overall length", value: "length_overall" },
    { label: "Overall width", value: "width_overall" },
    { label: "Hull width", value: "width_hull" },
  ] as const;

  export const lengthUnits = [
    { label: "m", value: "m", factor: 1 },
    { label: "cm", value: "cm", factor: 100 },
    { label: "mm", value: "mm", factor: 1000 },
  ] satisfies UnitOption[];

  let { data }: { data: PageData } = $props();

  let identifier = $state<string | null>(null);
  let displayName = $state<string | null>(null);
  let designations = $state<DesignationRow[]>([]);
  let dimensions = $state<DimensionRow[]>([]);

  function addDesignation() {
    designations.push({
      designation_short: "",
      designation_long: "",
      designationType: designationTypes[0].value,
      script: scriptOptions[0].value,
      reference: null,
      classification: {},
      keyword: [],
      releasability: [],
    });
  }

  function removeDesignation(index: number) {
    designations.splice(index, 1);
  }

  function addDimension() {
    dimensions.push({
      meters: null,
      displayValue: null,
      unit: lengthUnits[0].value,
      dimensionType: dimensionTypes[0].value,
      classification: {},
      keyword: [],
      releasability: [],
    });
  }

  function removeDimension(index: number) {
    dimensions.splice(index, 1);
  }

  async function handleSubmit() {
    const payload = {
      display_name: displayName,
      designations: designations
        .filter((d) => d.designation.trim() !== "")
        .map((d) => ({
          designation: d.designation,
          designation_type: d.designationType,
          script: d.script,
        })),
    };
  }

  async function searchReleasbility(query: string): Promise<SelectOption[]> {
    const response = await fetch(
      `/api/search-partner?query=${encodeURIComponent(query)}`,
    );

    if (!response.ok) {
      toast.error("Failed to search partner");
    }

    const buffer = await response.arrayBuffer();
    return decode(buffer) as SelectOption[];
  }
</script>

{#snippet securityForm(row)}
  <Select
    bind:value={row.classification}
    options={data.classification.options}
    placeholder="Classification"
  />
  <MultiSelect
    bind:selected={row.keyword}
    options={data.keyword.options}
    placeholder="Security keyword"
  />
  <MultiSelect
    bind:selected={row.releasability}
    options={data.releasability.options}
    placeholder="Releasability"
  />
{/snippet}

<div>
  <Input bind:value={identifier} placeholder="Identifier" />
  <Input bind:value={displayName} placeholder="Display name" />

  <fieldset>
    <legend>Designations</legend>
    {#each designations as row, i (i)}
      <div class="form-row">
        <div class="form-fields">
          <Input
            bind:value={row.designation_short}
            placeholder="Designation (short)"
          />
          <Input
            bind:value={row.designation_long}
            placeholder="Designation (long)"
          />
          <Select
            bind:value={row.designationType}
            options={designationTypes}
            placeholder="Type"
          />
          <Select
            bind:value={row.script}
            options={scriptOptions}
            placeholder="Alphabet"
          />
          {@render securityForm(row)}
        </div>
        <button
          type="button"
          onclick={() => removeDesignation(i)}
          disabled={designations.length === 1}
          aria-label="Remove designation"
        >
          ✕
        </button>
      </div>
    {/each}

    <Button type="button" onclick={addDesignation}>Add</Button>
  </fieldset>
  <fieldset>
    <legend>Dimension</legend>
    {#each dimensions as row, i (i)}
      <div class="form-row">
        <div class="form-fields">
          <UnitInput
            units={lengthUnits}
            placeholder="Measure"
            min="0"
            bind:unit={row.unit}
            bind:value={row.displayValue}
            bind:baseValue={row.meters}
          />
          <Select
            bind:value={row.dimensionType}
            options={dimensionTypes}
            placeholder="Type"
          />
          {@render securityForm(row)}
        </div>
        <button
          type="button"
          onclick={() => removeDimension(i)}
          disabled={dimensions.length === 1}
          aria-label="Remove dimension"
        >
          ✕
        </button>
      </div>
    {/each}
    <Button type="button" onclick={addDimension}>Add</Button>
  </fieldset>
  <Button type="submit">Save</Button>
</div>

<style>
  .form-row {
    display: flex;
  }

  .form-fields {
    display: flex;
    flex-direction: column;
    gap: var(--size-md);
  }
</style>
