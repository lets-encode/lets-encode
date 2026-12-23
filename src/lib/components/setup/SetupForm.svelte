<!--
  The score setup form in the side panel: in step 1 the key and time
  signature and the staves, in step 2 the groups; for a change of key and
  time signature (a segment's score definition task) its key and time
  signature, or that nothing changes, and the key of each staff. Docked below
  the score as a sheet, the steps head the form, unless the host shows them
  with the segments (`stepsAbove`).
-->
<script lang="ts">
  import { tick } from "svelte";
  import KeyTimeFields from "$lib/components/KeyTimeFields.svelte";
  import StaffKeySelect from "$lib/components/StaffKeySelect.svelte";
  import type { ChangeFields } from "$lib/setup/definition-starts.svelte.ts";
  import type { GroupMarking } from "$lib/setup/group-marking.svelte.ts";
  import type { EncodingStaves } from "$lib/setup/encoding-staves.svelte.ts";
  import type { SetupModel } from "$lib/setup/setup-model.svelte.ts";
  import type { SetupPreview } from "$lib/setup/setup-preview.svelte.ts";
  import type { StaffListEditor } from "$lib/setup/staff-list.svelte.ts";
  import { transposes, unpitched } from "$lib/staff-edit.ts";
  import GroupsStep from "./GroupsStep.svelte";
  import EncodingChanges from "./EncodingChanges.svelte";
  import SetupSteps from "./SetupSteps.svelte";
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
    ongo,
    markable,
    compact,
    tapWord,
    change = null,
    starts = [],
    selected = 0,
    onpick,
    stepsAbove = false,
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
    starts?: { name: string; short: string; kind: "movement" | "change" }[];
    selected?: number;
    onpick?: (i: number) => void;
    /** The steps are shown above the form also when docked. */
    stepsAbove?: boolean;
    /** The staves of the piece's uploaded encoding; null without one. */
    encoding?: EncodingStaves | null;
    /** Opens the docked sheet with the list of staves. */
    onlist?: () => void;
    /** Shows the measure with this index in the score. */
    onshow?: (measure: number) => void;
  } = $props();

  // Opens the sheet at staff `i` of the list.
  async function edit(i: number) {
    onlist();
    await tick();
    const row = staffList.list?.querySelectorAll<HTMLElement>(".staffrow")[i];
    row?.scrollIntoView({ block: "center" });
    row?.querySelector("input")?.focus({ preventScroll: true });
  }

  // Whether it is stated that nothing changes at the selected change.
  const nothing = $derived(change?.none === true);
</script>

<form
  class="setup"
  class:docked
  class:presses-docked={docked}
  onsubmit={(e) => e.preventDefault()}
>
  {#if docked && !stepsAbove}<SetupSteps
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
      <button
        type="button"
        class="chip-switch nochange"
        class:on={nothing}
        aria-pressed={nothing}
        onclick={() => (change.none = !change.none)}
        title="The key signature and the time signature stay the same at this measure: it was marked as a change by mistake."
        >No change here</button
      >
    </fieldset>
    <fieldset disabled={!canEdit}>
      <p
        class="setup-grouphead"
        title="A staff whose key signature is printed differently from the score's has its own here."
      >
        Key signature of each staff
      </p>
      <ol class="staffkeys">
        {#each change.staves as staff, i (i)}
          {@const n = i + 1}
          {#if !unpitched(staff) || change.staffKey(n) !== undefined}
            <li
              class:pointed={preview.pointedStaff === i}
              {...preview.pointAt(i)}
            >
              <span class="setup-staffno">{n}</span>
              <span class="keyname" class:unnamed={!staff.label}
                >{staff.label || "No instrument name"}</span
              >
              <StaffKeySelect
                value={change.staffKey(n)}
                followed={change.followedKey(n)}
                transposing={transposes(staff)}
                name={`Staff ${n}`}
                onchange={(key) => change.setStaffKey(n, key)}
              />
            </li>
          {/if}
        {/each}
      </ol>
    </fieldset>
  {:else if step === 1 && encoding && compact}
    <StaffPick {model} {encoding} {canEdit} {tapWord} {onlist} onedit={edit} />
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
  /* The staff blocks take the section's width up to a narrow margin. */
  .setup fieldset.sec-staves {
    padding-inline: 8px;
  }
  /* The sections about the encoding follow each other without the form's gap
     and end at the panel's lower edge. */
  .encoding {
    margin-bottom: -12px;
  }
  .nochange {
    margin-top: 10px;
  }
  /* The staves of a change, a line each: number, instrument, key. */
  .staffkeys {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .staffkeys li {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px;
    margin-inline: -6px;
    border-radius: 8px;
  }
  .staffkeys li.pointed {
    background: var(--bg-tint);
  }
  .keyname {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .keyname.unnamed {
    color: var(--ink-faint);
  }
  .staffkeys :global(.ctl.key) {
    flex: 0 0 96px;
    min-height: 32px;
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
