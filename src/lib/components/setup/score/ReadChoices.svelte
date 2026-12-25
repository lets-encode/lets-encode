<!--
  A place of the score for someone who does not edit it: what stands there in
  words, and for the reviewer the button that asks for a change of it.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import { openingTimes, staffKeysig } from "$lib/mei-facsimile.ts";
  import type { DefinitionStarts } from "$lib/setup/definition-starts.svelte.ts";
  import type { EncodingStaves } from "$lib/setup/encoding-staves.svelte.ts";
  import type { Choice } from "$lib/setup/score-surface.svelte.ts";
  import type { SetupModel } from "$lib/setup/setup-model.svelte.ts";
  import { meterText, symbolName } from "$lib/setup/setup-text.ts";
  import {
    clefText,
    isTablature,
    transOf,
    transposes,
    unpitched,
  } from "$lib/staff-edit.ts";
  import { keysigText, soundsText } from "$lib/transposition.ts";
  import MeasureChoices from "./MeasureChoices.svelte";

  let {
    choice,
    model,
    defs,
    encoding,
    onhide,
    onrequest,
  }: {
    choice: Choice;
    model: SetupModel;
    defs: DefinitionStarts;
    encoding: EncodingStaves | null;
    /** Hides the staff in this view; absent where nothing can be hidden. */
    onhide?: () => void;
    /** Asks for a change here; absent where none can be asked for, or where the
        open request names the place already. */
    onrequest?: () => void;
  } = $props();

  const rows = $derived.by((): [string, string][] => {
    if (choice.kind === "group") {
      const { group } = choice;
      return [
        ["Symbol", symbolName(group.symbol)],
        ["Staves", `${group.start}–${group.end}`],
        ["Name", group.label.trim() || "none"],
        ["Barlines", group.barThru ? "through all staves" : "per staff"],
        ...(group.symbol === "brace"
          ? [
              ["One instrument", group.oneInstrument ? "yes" : "no"] as [
                string,
                string,
              ],
            ]
          : []),
      ];
    }
    if (!("staff" in choice)) return [];
    const { staff } = choice;
    const i = model.staves.indexOf(staff);
    if (i < 0) return [];
    if (choice.kind === "clef")
      return [
        ["Clef", clefText(staff)],
        ...(staff.lines === 5
          ? []
          : [["Staff lines", `${staff.lines}`] as [string, string]]),
      ];
    if (choice.kind === "key" || choice.kind === "time") {
      const def = defs.defAt(choice.measure);
      if (!def) return [];
      if (choice.kind === "key")
        return [
          [
            "Key signature",
            isTablature(staff)
              ? "none"
              : keysigText(staffKeysig(def.keysig, def.staves[i])),
          ],
        ];
      const times = openingTimes(def);
      return [
        ["Time signature", meterText(times.staffMeters?.[i + 1] ?? times)],
      ];
    }
    return [
      ["Name", staff.label.trim() || "none"],
      ["Short name", staff.labelAbbr?.trim() || "none"],
      ...(transposes(staff) && !unpitched(staff)
        ? [["Sounds", soundsText(transOf(staff))] as [string, string]]
        : []),
      ...(encoding
        ? [["Music from", encoding.sourceText(staff)] as [string, string]]
        : []),
    ];
  });
</script>

{#if choice.kind === "measure"}
  <MeasureChoices {defs} measure={choice.measure} />
{:else if rows.length === 1}
  <p>{rows[0][1]}</p>
{:else}
  <dl>
    {#each rows as [term, value] (term)}
      <dt>{term}</dt>
      <dd>{value}</dd>
    {/each}
  </dl>
{/if}
{#if onrequest || onhide}
  <div class="line">
    {#if onrequest}
      <button type="button" class="btn btn-small btn-danger" onclick={onrequest}
        >Request a change</button
      >
    {/if}
    {#if onhide}
      <button
        type="button"
        class="btn btn-small"
        title="In this view only. The score keeps the staff."
        onclick={onhide}><Icon name="eye" />Hide this staff</button
      >
    {/if}
  </div>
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
  dd,
  p {
    margin: 0;
    font-weight: 600;
  }
</style>
