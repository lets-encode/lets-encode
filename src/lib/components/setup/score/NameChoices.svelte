<!--
  What belongs to the name of a staff while it is edited in the score: its short
  name and the instrument's transposition, and in a piece with an uploaded
  encoding where its music comes from.
-->
<script lang="ts">
  import StaffCustomPitch from "$lib/components/StaffCustomPitch.svelte";
  import StaffTransposeSelect from "$lib/components/StaffTransposeSelect.svelte";
  import type { StaffModel } from "$lib/mei-facsimile.ts";
  import type { StaffPitchEditor } from "$lib/staff-pitch.svelte.ts";
  import { transOf, transposes, unpitched } from "$lib/staff-edit.ts";
  import { soundsText } from "$lib/transposition.ts";

  let {
    staff,
    pitch,
    name,
    source = "",
    onname,
    onenter,
    onclose,
  }: {
    staff: StaffModel;
    pitch: StaffPitchEditor;
    /** The staff's name for the controls' accessible names. */
    name: string;
    /** Where its music comes from; '' in a piece without an encoding. */
    source?: string;
    /** The name as it is typed; absent where it is typed in the score. */
    onname?: (label: string) => void;
    /** The name was entered. */
    onenter?: () => void;
    /** The short name was entered: closes the fields. */
    onclose: () => void;
  } = $props();

  /** `then` runs once Enter ends a field's text. */
  const entered = (then?: () => void) => (e: KeyboardEvent) => {
    // In Safari the Enter that confirms composed text comes after the
    // composition, with the key code of one.
    if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    // The text is a step of its own in the undo history.
    (e.currentTarget as HTMLInputElement).blur();
    then?.();
  };
</script>

{#if onname}
  {#key staff}
    <label class="mfield long">
      <span>Name</span>
      <input
        class="ctl"
        type="text"
        value={staff.label}
        autocomplete="off"
        autocorrect="off"
        spellcheck="false"
        enterkeyhint="next"
        oninput={(e) => onname(e.currentTarget.value)}
        onkeydown={entered(onenter)}
      />
    </label>
  {/key}
{/if}

<div class="fields">
  <label class="mfield short">
    <span>Short name</span>
    <input
      class="ctl"
      type="text"
      autocorrect="off"
      bind:value={
        () => staff.labelAbbr ?? "",
        (text) => (staff.labelAbbr = text || undefined)
      }
      placeholder="e.g. Kl."
      enterkeyhint="done"
      onkeydown={entered(onclose)}
      title="Printed before the staff from the second system on. Leave empty for none."
    />
  </label>
  {#if !unpitched(staff)}
    <div class="mfield">
      <span>Transposition</span>
      <StaffTransposeSelect editor={pitch} {staff} {name} />
    </div>
  {/if}
</div>
{#if !unpitched(staff) && pitch.value(staff) === "other"}
  <div class="fields custom">
    <StaffCustomPitch editor={pitch} {staff} {name} />
  </div>
{/if}
{#if transposes(staff) && !unpitched(staff)}
  <p class="hint">Sounds {soundsText(transOf(staff))} than written.</p>
{/if}
{#if source}<p class="hint">{source}</p>{/if}

<style>
  .fields {
    display: flex;
    gap: 8px;
  }
  .fields > .mfield {
    flex: 1.7 1 0;
    min-width: 0;
  }
  .fields > .short {
    flex-grow: 1;
  }
  .long {
    margin-bottom: 8px;
  }
  .long .ctl,
  .fields :global(.ctl) {
    width: 100%;
    min-width: 0;
  }
  .custom {
    margin-top: 8px;
  }
</style>
