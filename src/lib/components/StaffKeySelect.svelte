<!--
  A staff's key signature: the one it follows, the score's moved by the
  staff's transposition, unless one is chosen for the staff alone.
-->
<script lang="ts">
  import { KEY_SIGNATURES } from "$lib/staff-edit.ts";
  import { keysigText } from "$lib/transposition.ts";

  let {
    value,
    followed,
    transposing,
    name,
    onchange,
  }: {
    /** The key chosen for the staff alone; undefined for none. */
    value: string | undefined;
    /** The key the staff has without one of its own. */
    followed: string;
    transposing: boolean;
    /** The staff's name for the control's accessible name. */
    name: string;
    /** Called with the key chosen for the staff alone, or undefined for the
        one it follows. */
    onchange: (value: string | undefined) => void;
  } = $props();
</script>

<select
  class="ctl key"
  value={value === undefined || value === followed ? "" : value}
  onchange={(e) => onchange((e.target as HTMLSelectElement).value || undefined)}
  aria-label={`${name}: key signature`}
  title={value === undefined
    ? transposing
      ? "The key signature of this staff: the score's, moved by the transposition."
      : "The key signature of this staff: the score's."
    : "The key signature of this staff, chosen for it alone."}
>
  <optgroup label={transposing ? "Score key, transposed" : "Score key"}>
    <option value="">{keysigText(followed)}</option>
  </optgroup>
  <optgroup label="This staff only">
    {#each KEY_SIGNATURES.filter((k) => k.value !== followed) as k (k.value)}
      <option value={k.value}>{k.label}</option>
    {/each}
  </optgroup>
</select>
