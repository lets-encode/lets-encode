<!--
  A staff's transposition, as the score definition editor edits it: a list, and
  "Other…", whose pitch fields StaffCustomPitch shows.
-->
<script lang="ts">
  import type { StaffModel } from "$lib/mei-facsimile.ts";
  import type { StaffPitchEditor } from "$lib/staff-pitch.svelte.ts";
  import { transOf, transposes } from "$lib/staff-edit.ts";
  import { COMMON_TRANSPOSITIONS, soundsText } from "$lib/transposition.ts";

  let {
    editor,
    staff,
    name,
  }: {
    editor: StaffPitchEditor;
    staff: StaffModel;
    /** The staff's name for the control's accessible name. */
    name: string;
  } = $props();
</script>

<select
  class="ctl trans"
  value={editor.value(staff)}
  onchange={(e) => editor.pick(staff, (e.target as HTMLSelectElement).value)}
  aria-label={`${name}: transposition`}
  title={transposes(staff)
    ? `Sounds ${soundsText(transOf(staff))} than written.`
    : "Whether the instrument transposes: its music is written at another pitch than it sounds."}
>
  <option value="none">Not transposing</option>
  {#each COMMON_TRANSPOSITIONS as t, n (n)}
    <option value={String(n)}>{t.label}</option>
  {/each}
  <option value="other">Other…</option>
</select>
