<!--
  The score definition form in the side panel: in step 1 the key and time
  signature and the staves, in step 2 the groups.
-->
<script lang="ts">
  import { tick } from "svelte";
  import KeyTimeFields, {
    keyField,
    meterField,
  } from "$lib/components/KeyTimeFields.svelte";
  import { focusField, type StaffField } from "$lib/setup/preview-fields.ts";
  import type { GroupMarking } from "$lib/setup/group-marking.svelte.ts";
  import type { EncodingStaves } from "$lib/setup/encoding-staves.svelte.ts";
  import type { SetupModel } from "$lib/setup/setup-model.svelte.ts";
  import type { SetupPreview } from "$lib/setup/setup-preview.svelte.ts";
  import type { StaffListEditor } from "$lib/setup/staff-list.svelte.ts";
  import GroupsStep from "./GroupsStep.svelte";
  import EncodingChanges from "./EncodingChanges.svelte";
  import StaffSignatures from "./StaffSignatures.svelte";
  import StaffTimeSelect from "$lib/components/StaffTimeSelect.svelte";
  import { statedTimes, timeOf } from "$lib/mei-facsimile.ts";
  import { ownTimesText } from "$lib/setup/setup-text.ts";
  import StaffPick from "./StaffPick.svelte";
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
    markable,
    compact,
    tapWord,
    encoding = null,
    onlist = () => {},
    onshow = () => {},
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
    /** Whether groups are being marked in the preview. */
    markable: boolean;
    /** Whether the docked sheet is closed. */
    compact: boolean;
    /** "Tap" on a touch screen, else "Click". */
    tapWord: string;
    /** The staves of the piece's uploaded encoding; null without one. */
    encoding?: EncodingStaves | null;
    /** Opens the docked sheet with the list of staves. */
    onlist?: () => void;
    /** Shows the measure with this index in the score. */
    onshow?: (measure: number) => void;
  } = $props();

  let meter = $state<HTMLElement>();
  let staffTimes = $state<StaffSignatures>();
  // Whether the time signatures of single staves are unfolded.
  let unfolded = $state(false);
  const times = $derived(statedTimes(model.scoreDef));
  /** Puts the cursor into a field of staff `i`, in the docked sheet with the
      list open. A staff without a key or time signature of its own leads to the
      score's. */
  export async function edit(i: number, field: StaffField = "name") {
    if (docked) onlist();
    const ownTime = field === "meter" && times.staffMeters?.[i + 1];
    if (ownTime) unfolded = true;
    await tick();
    if (ownTime) return staffTimes?.focus(i, "time");
    const row = staffList.list?.querySelectorAll<HTMLElement>(".staffrow")[i];
    if (docked) row?.scrollIntoView({ block: "center" });
    focusField(
      {
        name: () => row?.querySelector("input"),
        clef: () => row?.querySelector(".clef"),
        key: () => row?.querySelector(".key") ?? keyField(meter),
        meter: () => meterField(meter),
      }[field](),
    );
  }
</script>

<form
  class="setup"
  class:docked
  class:presses-docked={docked}
  onsubmit={(e) => e.preventDefault()}
>
  {#if step === 1 && encoding && compact}
    <StaffPick {model} {encoding} {canEdit} {tapWord} {onlist} onedit={edit} />
  {:else if step === 1}
    <fieldset disabled={!canEdit} class="sec-meter" bind:this={meter}>
      <p class="setup-grouphead">Key and time signature</p>
      <KeyTimeFields
        bind:keysig={model.keysig}
        bind:meterType={model.meterType}
        bind:meterCount={model.meterCount}
        bind:meterUnit={model.meterUnit}
        meterValid={model.meterValid}
      />
      {#if model.staves.length > 1}
        <div class="stafftimes">
          <StaffSignatures
            bind:this={staffTimes}
            label="Time signature of each staff"
            title="A staff whose time signature is printed differently from the score's has its own here."
            text={ownTimesText(times)}
            staves={model.staves}
            open={unfolded}
            onfold={() => (unfolded = !unfolded)}
            {preview}
          >
            {#snippet values(i)}
              <StaffTimeSelect
                value={model.staves[i].meter}
                followed={timeOf(times)}
                score={timeOf(times)}
                name={`Staff ${i + 1}`}
                onchange={(time) => (model.staves[i].meter = time)}
              />
            {/snippet}
          </StaffSignatures>
        </div>
      {/if}
    </fieldset>

    <fieldset disabled={!canEdit} class="sec-staves">
      <p class="setup-grouphead">Staves</p>
      <StaffList
        {model}
        editor={staffList}
        {preview}
        {canEdit}
        {stavesFixed}
        {encoding}
      />
    </fieldset>
    {#if encoding}
      <div class="encoding">
        <EncodingChanges
          {encoding}
          {canEdit}
          count={model.staves.length}
          {onshow}
        />
      </div>
    {/if}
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
  .stafftimes {
    margin: 6px 0 -8px;
  }
  /* The staff blocks take the section's width up to a narrow margin. */
  .setup fieldset.sec-staves {
    padding-inline: 8px;
  }
  /* The sections about the encoding follow each other without the form's gap
     and end at the panel's lower edge. */
  .encoding {
    margin-bottom: -12px;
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
