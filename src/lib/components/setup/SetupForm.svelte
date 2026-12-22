<!--
  The score setup form in the side panel: in step 1 the key and time
  signature and the staves, in step 2 the groups; for a change of key and
  time signature (a segment's score definition task) its key and time
  signature alone. Docked below the score as a sheet, the steps head the
  form.
-->
<script lang="ts">
  import KeyTimeFields from "$lib/components/KeyTimeFields.svelte";
  import type { ChangeFields } from "$lib/setup/definition-starts.svelte.ts";
  import type { GroupMarking } from "$lib/setup/group-marking.svelte.ts";
  import type { SetupModel } from "$lib/setup/setup-model.svelte.ts";
  import type { SetupPreview } from "$lib/setup/setup-preview.svelte.ts";
  import type { StaffListEditor } from "$lib/setup/staff-list.svelte.ts";
  import GroupsStep from "./GroupsStep.svelte";
  import SetupSteps from "./SetupSteps.svelte";
  import StaffList from "./StaffList.svelte";

  let {
    model,
    staffList,
    marking,
    preview,
    canEdit,
    stavesFixed,
    docked,
    step,
    ongo,
    markable,
    compact,
    tapWord,
    change = null,
    starts = [],
    selected = 0,
    onpick,
  }: {
    model: SetupModel;
    staffList: StaffListEditor;
    marking: GroupMarking;
    preview: SetupPreview;
    canEdit: boolean;
    /** Whether the piece's staves are fixed (FacsimileTaskData.stavesFixed). */
    stavesFixed: boolean | undefined;
    /** Whether the panel is docked below the score as a sheet. */
    docked: boolean;
    step: 1 | 2;
    ongo: (step: 1 | 2) => void;
    /** Whether groups are being marked in the preview. */
    markable: boolean;
    /** Whether the docked sheet is closed. */
    compact: boolean;
    /** "Tap" on a touch screen, else "Click". */
    tapWord: string;
    /** The selected change of key and time signature; null for the form's
        definition. */
    change?: ChangeFields | null;
    /** A segment's definition starts, for the steps (SetupSteps). */
    starts?: { name: string; kind: "movement" | "change" }[];
    selected?: number;
    onpick?: (i: number) => void;
  } = $props();
</script>

<form
  class="setup"
  class:docked
  class:presses-docked={docked}
  onsubmit={(e) => e.preventDefault()}
>
  {#if docked}<SetupSteps
      {step}
      staves={model.staves.length}
      groups={model.groups.length}
      {ongo}
      {starts}
      {selected}
      {onpick}
      docked
    />{/if}
  {#if change}
    <fieldset disabled={!canEdit} class="sec-meter">
      <p class="setup-grouphead">Key and time signature</p>
      <KeyTimeFields
        bind:keysig={change.keysig}
        bind:meterType={change.meterType}
        bind:meterCount={change.meterCount}
        bind:meterUnit={change.meterUnit}
        meterValid={change.meterValid}
      />
    </fieldset>
  {:else if step === 1}
    <fieldset disabled={!canEdit} class="sec-meter">
      <p class="setup-grouphead">Key and time signature</p>
      <KeyTimeFields
        bind:keysig={model.keysig}
        bind:meterType={model.meterType}
        bind:meterCount={model.meterCount}
        bind:meterUnit={model.meterUnit}
        meterValid={model.meterValid}
      />
    </fieldset>

    <fieldset disabled={!canEdit} class="sec-staves">
      <p class="setup-grouphead">Staves</p>
      <StaffList {model} editor={staffList} {preview} {canEdit} {stavesFixed} />
    </fieldset>
  {:else}
    <fieldset disabled={!canEdit} class="sec-groups">
      <p class="setup-grouphead">Groups</p>
      <GroupsStep {model} {marking} {canEdit} {markable} {compact} {tapWord} />
    </fieldset>
  {/if}
</form>

<style>
  /* ------------------------------------------------------------------- form */
  /* The form in the side panel: the step's sections. */
  .setup {
    display: flex;
    flex-direction: column;
    gap: 12px;
    container-type: inline-size;
  }
  /* Docked, the glyph selects are 32px high and the 32px buttons take a
     44px press (.presses-docked). */
  .setup.docked :global(.gsel) {
    min-height: 32px;
  }
  /* The step's sections share the panel's paper, a hairline between them
     running to its edges. */
  .setup fieldset {
    border: 0;
    padding: 0;
    margin: 0;
    min-width: 0;
  }
  .setup fieldset + fieldset {
    margin-inline: -16px;
    padding: 14px 16px 0;
    border-top: 1px solid var(--line);
  }
  /* The staff blocks take the section's width up to a narrow margin. */
  .setup fieldset.sec-staves {
    padding-inline: 8px;
  }
  /* The glyph select takes the look of the shared compact control (.ctl). */
  .setup :global(.gsel) {
    font: inherit;
    font-size: 13px;
    box-sizing: border-box;
    height: 32px;
    padding: 4px 8px;
    border: 1px solid var(--line-input);
    border-radius: 8px;
    background: var(--card);
    color: var(--ink);
    text-overflow: ellipsis;
  }
  .setup :global(.gsel:disabled) {
    color: var(--ink-faint);
    background: var(--bg-tint);
    cursor: not-allowed;
  }
</style>
