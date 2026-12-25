<!--
  A measure behind the opening: what changes there, where the values come from,
  and the button that removes the change; without one, what is in force and the
  change of the encoding or the transcription that is not used.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import {
    edited,
    type DefinitionStarts,
  } from "$lib/setup/definition-starts.svelte.ts";
  import {
    changeText,
    meterText,
    ownKeysText,
    ownTimesText,
    printedKey,
    printedKeyTitle,
    statedText,
    timesText,
  } from "$lib/setup/setup-text.ts";
  import type { KeyMeter } from "$lib/setup/segment-definitions.ts";
  import { keysigText } from "$lib/transposition.ts";

  let {
    defs,
    measure,
    onremove,
  }: {
    defs: DefinitionStarts;
    measure: number;
    /** Absent for someone who does not edit. */
    onremove?: () => void;
  } = $props();

  const change = $derived(defs.changeAt(measure));
  const inForce = $derived(defs.inForceAt(measure));
  const unused = $derived(defs.unused.find((u) => u.measure === measure));
  const origin = $derived(defs.origin ?? "encoding");
  const staves = $derived(defs.definitionOf(defs.movementAt(measure)).staves);
  const keyOf = (state: KeyMeter) =>
    keysigText(printedKey(state, staves).keysig);
  const originText = $derived(
    !change || !defs.origin
      ? ""
      : !change.proposed
        ? `Not in the ${origin}.`
        : edited(change)
          ? `The ${origin} has ${keyOf(change.proposed)} · ${meterText(change.proposed)}.`
          : `From the ${origin}.`,
  );
  const single = $derived(
    change
      ? [
          ownKeysText(change.after, change.staves),
          ownTimesText(change.after),
        ].filter(Boolean)
      : [],
  );
</script>

{#if change}
  <dl>
    <dt>Changes to</dt>
    <dd
      title={change.after.keysig === change.before.keysig
        ? undefined
        : printedKeyTitle(change.after, staves)}
    >
      {changeText(change.before, change.after, staves)}
    </dd>
    <dt>Before</dt>
    <dd title={printedKeyTitle(change.before, staves)}>
      {keyOf(change.before)} · {timesText(change.before)}
    </dd>
    {#if single.length}
      <dt>Single staves</dt>
      <dd>{single.join(" · ")}</dd>
    {/if}
  </dl>
  {#if originText}<p class="hint">{originText}</p>{/if}
  {#if onremove}
    <div class="line">
      <button
        type="button"
        class="btn btn-small btn-danger"
        title="Remove the change. Undo brings it back."
        onclick={onremove}><Icon name="trash" />Remove the change</button
      >
    </div>
  {/if}
{:else}
  <p class="state" title={printedKeyTitle(inForce, staves)}>
    <b>{keyOf(inForce)} · {timesText(inForce)}</b> since measure
    {inForce.since.label}
  </p>
  {#if onremove}
    <p class="hint">Key and Time above the score set a change here.</p>
  {/if}
  {#if unused && onremove}
    <div class="line">
      <button
        type="button"
        class="btn btn-small"
        title={`Set the change the ${origin} has here`}
        onclick={() => defs.use(measure)}
        ><Icon name="plus" />Use {statedText(unused.change, staves)} from the {origin}</button
      >
    </div>
  {/if}
{/if}

<style>
  dl {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 4px 12px;
    margin: 0;
  }
  dt {
    color: var(--ink-soft);
  }
  dd {
    margin: 0;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .state {
    margin: 0;
  }
  .state b {
    font-weight: 600;
  }
</style>
