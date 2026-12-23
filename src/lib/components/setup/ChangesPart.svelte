<!--
  The part "Changes" of a segment in the score definition's panel: its changes of
  key and time signature in score order, the selected measure's in place with its
  key and time signature, those of single staves folded to one line, and
  buttons that add and remove a change; below, the changes of the uploaded
  encoding or the transcription that are not used. Read-only the values are text.
  Docked as a sheet it shows the selected measure alone; closed and with nothing
  selected, the changes in one line.
-->
<script module lang="ts">
  // Whether the keys and time signatures of single staves are unfolded; held across changes.
  let unfolded = $state(false);
</script>

<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import { tick } from "svelte";
  import KeyTimeFields, {
    keyField,
    meterField,
  } from "$lib/components/KeyTimeFields.svelte";
  import StaffTimeSelect from "$lib/components/StaffTimeSelect.svelte";
  import StaffSignatures from "./StaffSignatures.svelte";
  import { focusField, type StaffField } from "$lib/setup/preview-fields.ts";
  import SelectionPanel from "$lib/components/SelectionPanel.svelte";
  import StaffKeySelect from "$lib/components/StaffKeySelect.svelte";
  import {
    sameTime,
    staffKeysig,
    timeOf,
    type TimeSignature,
  } from "$lib/mei-facsimile.ts";
  import {
    changesNothing,
    edited,
    type ChangeState,
    type DefinitionStarts,
  } from "$lib/setup/definition-starts.svelte.ts";
  import type {
    DefinitionPlace,
    KeyMeter,
  } from "$lib/setup/segment-definitions.ts";
  import type { SetupPreview } from "$lib/setup/setup-preview.svelte.ts";
  import {
    changeText,
    meterText,
    ownKeysText,
    ownTimesText,
    statedText,
    timesText,
  } from "$lib/setup/setup-text.ts";
  import { transposes, unpitched } from "$lib/staff-edit.ts";
  import { keysigText } from "$lib/transposition.ts";

  let {
    defs,
    segment,
    selected,
    preview,
    canEdit,
    docked,
    compact,
    tapWord,
    onselect,
    onstep,
    canStep,
    onlist,
    oncommit,
    oncompose,
    ondeselect,
  }: {
    defs: DefinitionStarts;
    /** The open segment's xml:id. */
    segment: string;
    /** The selected measure; null for none. */
    selected: DefinitionPlace | null;
    preview: SetupPreview;
    canEdit: boolean;
    /** The panel is docked as a sheet. */
    docked: boolean;
    /** The sheet is closed. */
    compact: boolean;
    /** "Tap" on a touch screen, else "Click". */
    tapWord: string;
    /** Selects a change and shows its measure. */
    onselect: (place: DefinitionPlace) => void;
    /** Selects the measure before or after. */
    onstep: (dir: -1 | 1) => void;
    canStep: (dir: -1 | 1) => boolean;
    /** Opens the sheet, or closes it. */
    onlist: (open: boolean) => void;
    /** Records the edits as one undoable step. */
    oncommit: () => void;
    /** Opens the panel's comment field; absent when no comment can be made. */
    oncompose?: () => void;
    /** Deselects the measure, on a touch screen. */
    ondeselect?: () => void;
  } = $props();

  const word = $derived(defs.origin ?? "encoding");
  const Word = $derived(word[0].toUpperCase() + word.slice(1));
  const changes = $derived(defs.changesIn(segment));
  const range = $derived(defs.segmentOf(segment));
  const unused = $derived(
    defs.unused.filter(
      ({ measure }) => range && measure >= range.from && measure < range.to,
    ),
  );
  const current = $derived(selected && defs.changeAt(selected.measure));
  const fields = $derived(
    selected && current ? defs.fieldsAt(selected.measure) : null,
  );
  // The changes, and the selected measure in its place among them.
  const rows = $derived(
    [...changes, ...(selected && !current ? [selected] : [])].sort(
      (a, b) => a.measure - b.measure,
    ),
  );
  const isChange = (row: DefinitionPlace): row is ChangeState => "own" in row;
  const textOf = ({ before, after }: ChangeState) => changeText(before, after);

  const originText = (change: ChangeState) =>
    !defs.origin
      ? ""
      : !change.proposed
        ? `Not in the ${word}`
        : edited(change)
          ? `From the ${word}, edited`
          : `From the ${word}`;
  /** The key and time signature the encoding or transcription has at a change
      where they are not those entered. */
  const proposedText = ({ proposed, after }: ChangeState) =>
    proposed
      ? [
          proposed.keysig === after.keysig ? "" : keysigText(proposed.keysig),
          meterText(proposed) === meterText(after) ? "" : meterText(proposed),
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
  const keyOf = ({ after, staves }: ChangeState, i: number) =>
    after.staffKeys?.[i + 1] ?? staffKeysig(after.keysig, staves[i]);
  const timeAt = (state: KeyMeter, i: number): TimeSignature =>
    state.staffMeters?.[i + 1] ?? timeOf(state);
  /** What the encoding or transcription has for staff `i` where it is not what
      was entered. */
  function noteOf(change: ChangeState, i: number): string {
    const { proposed, after, staves } = change;
    if (!proposed) return "";
    const key = proposed.staffKeys?.[i + 1];
    const time = timeAt(proposed, i);
    const texts = [
      key === undefined || unpitched(staves[i]) || key === keyOf(change, i)
        ? ""
        : keysigText(key),
      // The score's own difference is named with the score's fields.
      sameTime(time, timeAt(after, i)) ||
      !(proposed.staffMeters?.[i + 1] || after.staffMeters?.[i + 1])
        ? ""
        : meterText(time),
    ].filter(Boolean);
    return texts.length ? `${Word}: ${texts.join(" · ")}` : "";
  }

  let values = $state<HTMLElement>();
  let signatures = $state<StaffSignatures>();
  /** Puts the cursor into a field of the selected change: the key of staff `i`,
      whose list unfolds, or the time signature, the staff's where it has its
      own. The names and clefs are set in the part "Staves". */
  export async function edit(i: number, field: StaffField) {
    if (!fields || !current) return;
    if (field !== "key" && field !== "meter") return;
    if (field === "meter" && !current.after.staffMeters?.[i + 1])
      return focusField(meterField(values));
    if (field === "key" && unpitched(current.staves[i]))
      return focusField(keyField(values));
    unfolded = true;
    if (docked) onlist(true);
    await tick();
    signatures?.focus(i, field === "key" ? "key" : "time");
  }

  function fold() {
    unfolded = !(unfolded && !compact);
    if (docked) onlist(unfolded);
  }
</script>

{#snippet foldLine(change: ChangeState)}
  {@const { after, staves } = change}
  <StaffSignatures
    bind:this={signatures}
    label={staves.length > 1
      ? "Key and time of each staff"
      : "Key signature of each staff"}
    title="A staff whose key or time signature is printed differently from the score's has its own here."
    text={[ownKeysText(after, staves), ownTimesText(after)]
      .filter(Boolean)
      .join(" · ")}
    {staves}
    listed={(i) => staves.length > 1 || !unpitched(staves[i])}
    open={unfolded && !compact}
    onfold={fold}
    {preview}
    note={(i) => noteOf(change, i)}
  >
    {#snippet values(i)}
      {@const n = i + 1}
      {@const staff = staves[i]}
      {#if unpitched(staff)}
        <span class="key"></span>
      {:else if canEdit && fields}
        <StaffKeySelect
          value={fields.staffKey(n)}
          followed={fields.followedKey(n)}
          transposing={transposes(staff)}
          name={`Staff ${n}`}
          onchange={(key) => {
            fields.setStaffKey(n, key);
            oncommit();
          }}
        />
      {:else}
        <span class="key">{keysigText(keyOf(change, i))}</span>
      {/if}
      {#if staves.length > 1}
        {#if canEdit && fields}
          <StaffTimeSelect
            value={fields.staffTime(n)}
            followed={fields.followedTime(n)}
            score={fields.scoreTime}
            name={`Staff ${n}`}
            onchange={(time) => {
              fields.setStaffTime(n, time);
              oncommit();
            }}
          />
        {:else}
          <span class="time">{meterText(timeAt(after, i))}</span>
        {/if}
      {/if}
    {/snippet}
  </StaffSignatures>
{/snippet}

{#snippet asBefore(value: string, before: string)}
  {value}{value === before ? ", as before" : `, before ${before}`}
{/snippet}

<!-- The selected measure: its change, or the key and time signature in force
     at it. -->
{#snippet block(place: DefinitionPlace)}
  {@const starts = defs.movements.some((m) => m.measure === place.measure)}
  {@const change = current}
  <div class="block" class:flat={docked}>
    <SelectionPanel
      glyph="measure"
      tone="var(--ink-measure)"
      page={place.at.page}
      item="measure"
      {onstep}
      {canStep}
      keys={["A", "D"]}
      tool={docked && canEdit && change ? trash : undefined}
      actions={canEdit && !starts && !(docked && change) ? actions : undefined}
      oncomment={docked && change ? undefined : oncompose}
      commentTitle={`Comment on measure ${place.label}`}
      {ondeselect}
      deselectTitle="Deselect the measure"
      details={change ? details : undefined}
    >
      {#snippet name()}Measure {place.label}{/snippet}
      {#if !change}
        {@const state = defs.inForceAt(place.measure)}
        <p class="since">
          {#if starts}
            The movement starts here. Its key and time signature are set in <b
              >Staves</b
            >.
          {:else}
            <b>{keysigText(state.keysig)} · {timesText(state)}</b> since measure
            {state.since.label}
          {/if}
        </p>
      {/if}
    </SelectionPanel>
  </div>

  {#snippet trash()}
    <button
      type="button"
      class="btn btn-icon btn-danger"
      aria-label={`Remove the change at measure ${place.label}`}
      title="Remove the change. Undo brings it back."
      onclick={() => defs.remove(place.measure)}><Icon name="trash" /></button
    >
  {/snippet}
  {#snippet actions()}
    {#if change}
      <button
        type="button"
        class="btn btn-small btn-danger"
        title="Remove the change. Undo brings it back."
        onclick={() => defs.remove(place.measure)}
        ><Icon name="trash" />Remove</button
      >
    {:else}
      <button
        type="button"
        class="btn btn-small"
        title="The key or time signature changes at this measure"
        onclick={() => defs.add(place.measure)}
        ><Icon name="plus" />Add change</button
      >
    {/if}
  {/snippet}
  {#snippet details()}
    {#if change}
      {#if canEdit && fields}
        <!-- An entered value is one undoable step once its field is left. -->
        <fieldset onchange={oncommit} bind:this={values}>
          <KeyTimeFields
            bind:keysig={fields.keysig}
            bind:meterType={
              () => fields.meterType,
              (type) => {
                fields.meterType = type;
                oncommit();
              }
            }
            bind:meterCount={fields.meterCount}
            bind:meterUnit={fields.meterUnit}
            meterValid={fields.meterValid}
          />
        </fieldset>
        {#if proposedText(change)}
          <p class="origin">{Word}: {proposedText(change)}</p>
        {/if}
      {:else}
        <dl>
          <dt>Key signature</dt>
          <dd>
            {@render asBefore(
              keysigText(change.after.keysig),
              keysigText(change.before.keysig),
            )}
          </dd>
          <dt>Time signature</dt>
          <dd>
            {@render asBefore(
              meterText(change.after),
              meterText(change.before),
            )}
          </dd>
        </dl>
      {/if}
      {@render foldLine(change)}
      {#if defs.origin && !docked}
        <p class="origin">{originText(change)}</p>
      {/if}
    {/if}
  {/snippet}
{/snippet}

{#if docked && selected}
  {@render block(selected)}
{:else if compact}
  <div class="line">
    <b>Changes</b>
    <span
      >{changes.map((c) => `${c.label} · ${textOf(c)}`).join(", ") ||
        (canEdit
          ? `${tapWord} the measure where one starts`
          : "None set")}</span
    >
    {#if changes.length || unused.length}
      <button type="button" class="btn btn-small" onclick={() => onlist(true)}
        >List</button
      >
    {/if}
  </div>
{:else}
  <div class="changes">
    <p class="setup-grouphead">
      Changes{#if !changes.length}<span>none set</span>{/if}
    </p>
    {#if !selected}
      <p class="selnone">
        {tapWord}
        {canEdit
          ? "the measure where the key or time signature changes"
          : "a change or a measure to see its key and time signature"}.
      </p>
    {/if}
    {#each rows as row (row.measure)}
      {#if row.measure === selected?.measure}
        {@render block(selected)}
      {:else if isChange(row)}
        <button
          type="button"
          class="row press-docked"
          class:bad={changesNothing(row)}
          onclick={() => onselect(row)}
          ><span
            ><b>{row.label} · {textOf(row)}</b>{#if defs.origin}<small
                >{originText(row)}</small
              >{/if}</span
          ><Icon name="chevron-right" /></button
        >
      {/if}
    {/each}
  </div>
  {#if unused.length}
    <section class="unused on-tint">
      <p class="setup-grouphead">Not used</p>
      <ul>
        {#each unused as place (place.measure)}
          <li>
            <span>{place.label} · {statedText(place.change)}</span>
            {#if canEdit}
              <button
                type="button"
                class="btn btn-small press-docked"
                onclick={() => defs.use(place.measure)}
                aria-label={`Use the change at measure ${place.label}`}
                title="Put this change back into the list">Use</button
              >
            {/if}
          </li>
        {/each}
      </ul>
    </section>
  {/if}
{/if}

<style>
  .changes {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .setup-grouphead {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin-bottom: 4px;
  }
  .setup-grouphead span {
    font-weight: 400;
    font-size: 12px;
    color: var(--ink-soft);
  }
  /* A change: its measure and values, where they come from below them. */
  .row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 36px;
    margin-inline: -8px;
    padding: 4px 8px;
    font: inherit;
    color: var(--ink);
    text-align: left;
    background: none;
    border: 0;
    border-radius: 10px;
    cursor: pointer;
  }
  @media (hover: hover) {
    .row:hover {
      background: var(--btn-bg-hover, var(--soft-hover));
    }
  }
  .row > span {
    flex: 1;
    min-width: 0;
  }
  .row b {
    font: 600 13px var(--font);
    font-variant-numeric: tabular-nums;
  }
  .row.bad b {
    color: var(--danger);
  }
  .row small {
    display: block;
    font-size: 12px;
    line-height: 1.35;
    color: var(--ink-soft);
  }
  .row :global(svg) {
    flex: none;
    color: var(--ink-faint);
  }
  /* The selected measure, unfolded in its place in the list. */
  .block:not(.flat) {
    margin: 4px -8px;
    padding: 8px 8px 10px;
    border-radius: 12px;
    background: var(--st-wash);
    box-shadow: inset 0 0 0 1px
      color-mix(in srgb, var(--st) 24%, var(--st-wash));
  }
  .block :global(.selpanel) {
    gap: 9px;
  }
  .since,
  .origin {
    margin: 0;
    font-size: 12.5px;
    color: var(--ink-soft);
  }
  .since b {
    font-weight: 600;
    color: var(--ink);
  }
  .origin {
    font-size: 12px;
  }
  fieldset {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
  dl {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 4px 12px;
    margin: 0;
    font-size: 12.5px;
  }
  dt {
    font-weight: 600;
    color: var(--ink-faint);
  }
  dd {
    margin: 0;
  }
  /* The closed sheet's line. */
  .line {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 32px;
    font-size: 12.5px;
  }
  .line b {
    font-weight: 600;
  }
  .line span {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ink-soft);
    font-variant-numeric: tabular-nums;
  }
  /* On the panel's slate band, over its full width and to its lower edge. */
  .unused {
    margin: 12px -16px -14px;
    padding: 12px 16px;
    background: var(--bg-alt);
    border-top: 1px solid var(--line);
  }
  .unused ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .unused li {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }
  .unused li span {
    flex: 1;
    min-width: 0;
  }
</style>
