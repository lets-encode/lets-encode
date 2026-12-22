<!--
  A staff's transposition and key signature, as the score setup and the score
  check edit them: the transposition from a list (or "Other…", whose pitch
  fields StaffCustomPitch shows), and the key, which follows the score's
  unless one is chosen for the staff alone.
-->
<script lang="ts">
  import type { StaffModel } from "$lib/mei-facsimile.ts";
  import type { StaffPitchEditor } from "$lib/staff-pitch.svelte.ts";
  import StaffKeySelect from "$lib/components/StaffKeySelect.svelte";
  import {
    followedKey,
    settleKey,
    transOf,
    transposes,
  } from "$lib/staff-edit.ts";
  import { COMMON_TRANSPOSITIONS, soundsText } from "$lib/transposition.ts";

  let {
    editor,
    staff,
    scoreKey,
    name,
  }: {
    editor: StaffPitchEditor;
    staff: StaffModel;
    /** The score's key signature. */
    scoreKey: string;
    /** The staff's name for the controls' accessible names. */
    name: string;
  } = $props();

  const followed = $derived(followedKey(scoreKey, staff));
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
<StaffKeySelect
  value={staff.keysig}
  {followed}
  transposing={transposes(staff)}
  {name}
  onchange={(key) => {
    if (key === undefined) delete staff.keysig;
    else staff.keysig = key;
    settleKey(scoreKey, staff);
  }}
/>
