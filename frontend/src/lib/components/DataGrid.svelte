<script
  lang="ts"
  generics="T extends Record<string, unknown> = Record<string, unknown>"
>
  import { Grid, HeaderMenu, Tooltip, Willow } from "@svar-ui/svelte-grid";
  type TID = string | number;
  import Button from "#lib/components/Button.svelte";
  import DropdownMenu from "#lib/components/DropdownMenu.svelte";
  import Input from "#lib/components/Input.svelte";
  import Modal from "#lib/components/Modal.svelte";
  import Select from "#lib/components/Select.svelte";
  import TextArea from "#lib/components/TextArea.svelte";
  import MultiAutocomplete from "#lib/components/MultiAutocomplete.svelte";
  import Autocomplete from "#lib/components/Autocomplete.svelte";
  import { toast } from "#lib/stores/toast.svelte.js";
  import { fetchMsgpack } from "#lib/utils/msgpack.js";
  import { exportFile, parseCsv, parseJson } from "#lib/utils/io.js";
  import type {
    ComponentExports,
    DataGridColumn,
    SelectOption,
  } from "#lib/utils/types.js";

  type FormMode = "add" | "edit";

  type GridApi = ComponentExports<typeof Grid>;

  interface FormState {
    open: boolean;
    mode: FormMode;
    rowId: TID | null;
  }

  interface ValidationResult {
    valid: boolean;
    message: string | null;
  }

  interface Props {
    columns: DataGridColumn[];
    data: T[];
    insertApi: string;
    updateApi: string;
    deleteApi: string;
    inputIds?: Set<string>;
    validateInputRow?: (
      inputRow: Partial<T>,
      existingRows: T[],
    ) => ValidationResult;
  }

  let {
    columns,
    data,
    insertApi,
    updateApi,
    deleteApi,
    validateInputRow,
  }: Props = $props();

  let gridWrapper: HTMLElement | null = null;
  let fileInput: HTMLInputElement | null = null;

  let api = $state<GridApi | undefined>();
  let form = $state<FormState>({
    open: false,
    mode: "add",
    rowId: null,
  });

  let selectedRows = $state<TID[]>([]);
  let inputRow = $state<Partial<T>>({});
  let columnErrors = $state<Record<string, string>>({});

  let history = $derived(api?.getReactiveState().history);
  let numSelectedRows = $derived(selectedRows.length);
  let editColumns = $derived(columns.filter((c) => c.hasOwnProperty("editor")));

  let isDragging = $state<boolean>(false);

  function init(gridApi: GridApi) {
    gridApi.intercept("open-editor", ({ id }: { id: TID }) => {
      openEdit(id);
      return false;
    });
  }

  const updateSelected = () => {
    if (!api) return;
    selectedRows = api.getState().selectedRows ?? [];
  };

  function handleUndo(gridApi: GridApi | undefined) {
    gridApi?.exec("undo");
  }

  function handleRedo(gridApi: GridApi | undefined) {
    gridApi?.exec("redo");
  }

  function getInitialRow(source?: Partial<T>): Partial<T> {
    const row: Record<string, unknown> = source ? structuredClone(source) : {};
    for (const col of editColumns) {
      if (col.editor === "multi-autocomplete" && !Array.isArray(row[col.id])) {
        row[col.id] = [];
      }
    }
    return row as Partial<T>;
  }

  function openEdit(id: TID) {
    if (!api) return;
    const row = structuredClone(api.getRow(id)) as T;

    form.open = true;
    form.mode = "edit";
    form.rowId = id;
    inputRow = row;
  }

  function openAdd() {
    form.open = true;
    form.mode = "add";
    form.rowId = null;
    inputRow = getInitialRow();
  }

  function resetAddForm() {
    inputRow = {};
  }

  function closeForm() {
    form.open = false;
    form.rowId = null;
    inputRow = {};
    columnErrors = {};
  }

  async function addRow() {
    const result = await fetchMsgpack<{ inserted_row?: Partial<T> }>(
      insertApi,
      {
        method: "POST",
        body: $state.snapshot(inputRow),
      },
    );

    if (!result.ok) {
      toast.error(
        `Failed to insert row: ${result.error.message} (${result.error.status})`,
      );
      return;
    }

    const baseRow = $state.snapshot(inputRow) as Record<string, unknown>;
    const newRow = result.data?.inserted_row
      ? { ...baseRow, ...result.data.inserted_row }
      : baseRow;

    api?.exec("add-row", {
      row: newRow,
    });
  }

  async function updateRow() {
    if (!form.rowId) return;

    const result = await fetchMsgpack<{ updated_row?: Partial<T> }>(updateApi, {
      method: "POST",
      body: inputRow,
    });

    if (!result.ok) {
      toast.error(
        `Failed to update row: ${result.error.message} (${result.error.status})`,
      );
      return;
    }

    const baseRow = $state.snapshot(inputRow) as Record<string, unknown>;
    const newRow = result.data?.updated_row
      ? { ...baseRow, ...result.data.updated_row }
      : baseRow;

    api?.exec("update-row", {
      id: form.rowId,
      row: newRow,
    });
  }

  function deleteRow() {
    const ids = api?.getState().selectedRows;
    if (!ids) return;
    return;
  }

  function getComparableValue(value: unknown): unknown {
    if (typeof value === "object" && value !== null && "value" in value) {
      return value.value;
    }

    return value;
  }

  async function validateColumn(
    column: DataGridColumn,
    value: unknown,
    rowId: TID | null,
  ): Promise<string | null> {
    if (column.validate) {
      try {
        const isValid = await column.validate(value);
        if (!isValid) {
          return `Invalid value for ${column.header}`;
        }
      } catch (error) {
        return error instanceof Error
          ? error.message
          : `Validation failed for ${column.header}`;
      }
    }
    if (column.unique && api) {
      const comparableValue = getComparableValue(value);

      const duplicate = api
        .getState()
        .data.some(
          (row) =>
            row.id !== rowId &&
            getComparableValue(row[column.id]) === comparableValue,
        );

      if (duplicate) {
        return "Value already exists in data grid";
      }
    }

    if (column.required && value == null) {
      return "Value cannot be empty";
    }

    return null;
  }

  async function saveForm(event: SubmitEvent) {
    event.preventDefault();

    const errors = await Promise.all(
      editColumns.map((column) =>
        validateColumn(column, inputRow[column.id], form.rowId).then(
          (error) => [column.id, error] as const,
        ),
      ),
    );

    const newErrors = Object.fromEntries(
      errors.filter(([, error]) => error !== null),
    );

    for (const key in columnErrors) delete columnErrors[key];

    if (Object.keys(newErrors).length > 0) {
      Object.assign(columnErrors, newErrors);
      return;
    }

    if (validateInputRow && api) {
      const validationResult = validateInputRow(
        inputRow,
        api.getState().data as T[],
      );
      if (!validationResult.valid) {
        console.error(validationResult.message);
        return;
      }
    }

    if (form.mode === "add") {
      await addRow();
      resetAddForm();
    } else if (form.mode === "edit") {
      await updateRow();
      closeForm();
    }
  }

  function getAutocompleteValue(columnId: string): SelectOption | null {
    const value = inputRow[columnId];

    if (
      typeof value === "object" &&
      value !== null &&
      "value" in value &&
      "label" in value &&
      typeof value.value === "string" &&
      typeof value.label === "string"
    ) {
      return value as SelectOption;
    }

    return null;
  }

  function updateAutocompleteValue(
    columnId: string,
    value: SelectOption | null,
  ) {
    (inputRow as Record<string, unknown>)[columnId] = value;
  }

  function selectAllRows() {
    const gridApi = api;
    if (!gridApi) return;
    const allRows = gridApi.getState().data;
    allRows.forEach((row) => {
      gridApi.exec("select-row", { id: row.id, toggle: true, mode: true });
    });
    updateSelected();
  }

  function exportToJson() {
    if (!api) return;
    const gridData = api.getState().data;
    const json = JSON.stringify(gridData);
    const blob = new Blob([json], { type: "application/json" });
    const fileName = `grid_data_${new Date().toISOString().split("T")[0]}.json`;
    exportFile(blob, fileName);
  }

  function exportToCsv() {
    if (!api) return;
    const gridData = api.getState().data;

    const headers = columns.map((col) => col.id).join(",");

    const rows = gridData.map((row) => {
      return columns
        .map((col) => {
          const value = row[col.id];
          if (value === null || value === undefined) return "";
          const stringValue = String(value);
          if (
            stringValue.includes(",") ||
            stringValue.includes('"') ||
            stringValue.includes("\n")
          ) {
            return `"${stringValue.replace(/"/g, '""')}"`;
          }
          return stringValue;
        })
        .join(",");
    });

    const csv = [headers, ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const fileName = `grid_export_${new Date().toISOString().split("T")[0]}.csv`;
    exportFile(blob, fileName);
  }

  async function importData(file: File) {
    try {
      const text = await file.text();
      let importedRows: Record<string, string | number>[] = [];

      if (file.name.endsWith(".json")) {
        importedRows = parseJson(text);
      } else if (file.name.endsWith(".csv")) {
        importedRows = parseCsv(text);
      } else {
        throw new Error("Unsupported file type. Please use .json or .csv");
      }

      const columnIds = new Set(columns.map((c) => c.id));

      importedRows.forEach((row) => {
        const rowColumns = new Set(Object.keys(row));
        const validColumns = columnIds.intersection(rowColumns);
        const filteredRow = Object.fromEntries(
          Object.entries(row).filter(([key]) => validColumns.has(key)),
        );

        api?.exec("add-row", { row: filteredRow });
      });

      console.log(`Successfully imported ${importedRows.length} rows`);
    } catch (error) {
      console.log("Import failed:", error);
      const message = error instanceof Error ? error.message : String(error);
      alert(`Import failed: ${message}`);
    }
  }

  function onfileselect(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];

    if (file) {
      importData(file);
    }
    input.value = "";
  }

  function openFileDialog() {
    fileInput?.click();
  }

  function handleDragOver(event: DragEvent) {
    event.preventDefault();
    isDragging = true;
  }

  function handleDragLeave(event: DragEvent) {
    event.preventDefault();
    isDragging = false;
  }

  function handleDrop(event: DragEvent) {
    event.preventDefault();
    isDragging = false;

    const file = event.dataTransfer?.files[0];
    if (file) {
      importData(file);
    }
  }

  function handleClickOutside(event: MouseEvent) {
    if (!api || selectedRows.length === 0) return;

    const target = event.target as HTMLElement;
    const isButton =
      target.closest("button") || target.closest('[role="button"]');

    const gridApi = api;
    if (gridWrapper && !gridWrapper.contains(target) && !isButton) {
      selectedRows.forEach((id) => {
        gridApi.exec("select-row", { id: id, toggle: true, mode: false });
      });
      updateSelected();
    }
  }

  $effect(() => {
    document.addEventListener("pointerdown", handleClickOutside);

    return () => {
      document.removeEventListener("pointerdown", handleClickOutside);
    };
  });
</script>

<div class="grid-container">
  <div class="grid-toolbar">
    <Button
      onclick={() => handleUndo(api)}
      disabled={history && !$history?.undo}
    >
      Undo
    </Button>
    <Button
      onclick={() => handleRedo(api)}
      disabled={history && !$history?.redo}
    >
      Redo
    </Button>
    <Button onclick={openAdd}>Add</Button>
    <Button onclick={selectAllRows}>Select all</Button>
    <Button onclick={deleteRow} disabled={!selectedRows.length}>Delete</Button>
    <DropdownMenu label="Export">
      <Button onclick={exportToJson}>JSON</Button>
      <Button onclick={exportToCsv}>CSV</Button>
    </DropdownMenu>
    <Button onclick={openFileDialog}>Import</Button>
  </div>

  <input
    type="file"
    accept=".json,.csv"
    bind:this={fileInput}
    onchange={onfileselect}
    style="display: none"
  />

  <div
    class="grid"
    class:dragging={isDragging}
    bind:this={gridWrapper}
    ondragover={handleDragOver}
    ondragleave={handleDragLeave}
    ondrop={handleDrop}
    role="none"
  >
    {#if isDragging}
      <div class="drop-overlay">
        <div class="drop-message">Drop file to import</div>
      </div>
    {/if}
    <Willow>
      <Tooltip {api}>
        <HeaderMenu {api}>
          <Grid
            bind:this={api}
            {data}
            {columns}
            {init}
            multiselect={true}
            onselectrow={updateSelected}
          />
        </HeaderMenu>
      </Tooltip>
    </Willow>
  </div>

  <div class="grid-footer">
    {#if numSelectedRows > 0}
      <span>{numSelectedRows} rows selected</span>
    {/if}
  </div>
</div>

<Modal bind:open={form.open}>
  <form class="grid-form" onsubmit={saveForm}>
    {#each editColumns as column}
      {#if column.editor === "text"}
        <Input
          bind:value={
            () => (inputRow[column.id] as string | null | undefined) ?? "",
            (v) => ((inputRow as Record<string, unknown>)[column.id] = v)
          }
          placeholder={`${column.header}${column.required ? "*" : ""}`}
        />
      {:else if column.editor === "number"}
        <Input
          bind:value={
            () => (inputRow[column.id] as number | null | undefined) ?? null,
            (v) => ((inputRow as Record<string, unknown>)[column.id] = v)
          }
          placeholder={`${column.header}${column.required ? "*" : ""}`}
          type="number"
          min="0"
        />
      {:else if column.editor === "textarea"}
        <TextArea
          bind:value={
            () => (inputRow[column.id] as string | undefined) ?? "",
            (v) => ((inputRow as Record<string, unknown>)[column.id] = v)
          }
          placeholder={`${column.header}${column.required ? "*" : ""}`}
        />
      {:else if column.editor === "select"}
        <Select
          bind:value={
            () => (inputRow[column.id] as string | null | undefined) ?? null,
            (v) => ((inputRow as Record<string, unknown>)[column.id] = v)
          }
          options={column.selectOptions ?? []}
          placeholder={`${column.header}${column.required ? "*" : ""}`}
        />
      {:else if column.editor === "autocomplete"}
        <Autocomplete
          value={getAutocompleteValue(column.id)}
          fetchOptions={column.fetchOptions ?? (() => [])}
          onchange={(value) => updateAutocompleteValue(column.id, value)}
          placeholder={`${column.header}${column.required ? "*" : ""}`}
        />
      {:else if column.editor === "multi-autocomplete"}
        <MultiAutocomplete
          bind:selected={
            () =>
              (inputRow[column.id] as
                { label: string; value: string }[] | undefined) ?? [],
            (v) => ((inputRow as Record<string, unknown>)[column.id] = v)
          }
          fetchOptions={column.fetchOptions ?? (() => [])}
          placeholder={`${column.header}${column.required ? "*" : ""}`}
        />
      {/if}
      {#if columnErrors[column.id]}
        <span class="error">
          {columnErrors[column.id]}
        </span>
      {/if}
    {/each}

    <Button type="submit">
      {form.mode === "add" ? "Add row" : "Save changes"}
    </Button>
  </form>
</Modal>

<style>
  .grid-container {
    display: grid;
    grid-template-rows: auto 1fr auto;
  }

  .grid {
    height: 100%;
    overflow-y: scroll;

    &.dragging {
      outline: 2px dashed #4a90e2;
      outline-offset: -2px;
    }
  }

  .drop-overlay {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: rgba(74, 144, 226, 0.1);
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
    z-index: 10;
  }

  .drop-message {
    background: #4a90e2;
    color: oklch(var(--color-text));
    padding: 1rem 2rem;
    border-radius: var(--size-sm);
    font-size: var(--text-lg);
    font-weight: var(--font-bold);
    box-shadow: 0 4px 12px rgba(0 0 0 0.15);
  }

  .grid-toolbar {
    display: flex;
    gap: var(--size-md);
  }

  .grid-form {
    display: flex;
    flex-direction: column;
    gap: var(--size-md);
  }

  .grid-footer {
    min-height: calc(1rem + var(--size-sm));
    padding: var(--size-sm);
    background: oklch(var(--color-secondary-accent));
  }

  .error {
    color: red;
    font-size: var(--text-sm);
  }
</style>
