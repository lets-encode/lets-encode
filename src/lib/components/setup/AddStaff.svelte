<!--
  "Add staff" of the score definition: adds a staff below the last one, brings its
  row into view, opening the list where the panel shows something else, and puts
  the cursor into its name.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import { MAX_STAVES } from "$lib/setup/score-def.ts";
  import type { StaffListEditor } from "$lib/setup/staff-list.svelte.ts";

  let {
    count,
    editor,
    stavesFixed,
    encoded,
    onopen,
  }: {
    /** How many staves there are. */
    count: number;
    editor: StaffListEditor;
    /** Whether the piece's staves are fixed (FacsimileTaskData.stavesFixed). */
    stavesFixed: boolean | undefined;
    /** The piece has an uploaded encoding. */
    encoded: boolean;
    /** Shows the list of staves in the panel; absent where it is shown. */
    onopen?: () => void;
  } = $props();

  function add() {
    onopen?.();
    void editor.addToEdit();
  }
</script>

<button
  type="button"
  class="btn btn-small press-docked"
  onclick={add}
  disabled={count >= MAX_STAVES || stavesFixed}
  title={stavesFixed
    ? "The staves come from the staff naming. They cannot be added or removed here."
    : encoded
      ? "Add an empty staff below the last one: one the encoding lacks."
      : "Add a staff below the last one."}><Icon name="plus" />Add staff</button
>
