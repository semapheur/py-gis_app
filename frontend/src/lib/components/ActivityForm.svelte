<script lang="ts">
  import Input from "#lib/components/Input.svelte";
  import Select from "#lib/components/Select.svelte";
  import TextArea from "#lib/components/TextArea.svelte";

  import {
    activityTypes,
    type ActivityData,
  } from "#lib/contexts/annotate.svelte.js";

  type ActivityPatch = Partial<ActivityData>;

  interface Props {
    value: ActivityData | ActivityPatch;
    onchange: (value: ActivityData | ActivityPatch) => void;
    onvalid?: (valid: boolean) => void;
    bulk?: boolean;
  }

  let { value, onchange, onvalid, bulk = false }: Props = $props();

  function update<K extends keyof ActivityData>(
    key: K,
    v: ActivityData[K] | undefined,
  ) {
    const next = { ...value, [key]: v };

    if (bulk && v === undefined) {
      delete (next as ActivityPatch)[key];
    }

    onchange(next);
    onvalid?.(isValid(next));
  }

  function isValid(v: ActivityData | ActivityPatch) {
    if (bulk) {
      return true;
    }

    const full = v as ActivityData;
    return Boolean(full.type);
  }
</script>

<form class="form">
  <Input
    placeholder="Summary"
    value={value.summary}
    oninput={(e) => {
      const v = e.currentTarget.value;
      update("summary", v || (bulk ? undefined : v));
    }}
  />
  <Select
    options={activityTypes}
    placeholder="Confidence"
    value={value.type}
    onchange={(e) => {
      const v = e.currentTarget.value;
      update("type", v || (bulk ? undefined : v));
    }}
  />
  <TextArea
    placeholder="Observed activity"
    value={value.observed}
    onchange={(e) => {
      const v = e.currentTarget.value;
      update("observed", v || (bulk ? undefined : v));
    }}
  />
  <TextArea
    placeholder="Comment"
    value={value.comment}
    onchange={(e) => {
      const v = e.currentTarget.value;
      update("comment", v || (bulk ? undefined : v));
    }}
  />
</form>
