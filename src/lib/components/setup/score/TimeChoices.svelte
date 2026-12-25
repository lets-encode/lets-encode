<!--
  The time signatures to choose from: the two symbols, common ones, and two
  fields for any other.
-->
<script lang="ts">
  import MusicGlyph from "$lib/components/MusicGlyph.svelte";
  import { sameTime, type TimeSignature } from "$lib/mei-facsimile.ts";
  import { meterFields, meterValidOf } from "$lib/setup/score-def.ts";
  import { meterText } from "$lib/setup/setup-text.ts";

  let {
    value,
    onchoose,
  }: { value: TimeSignature; onchoose: (time: TimeSignature) => void } =
    $props();

  const UNITS = ["1", "2", "4", "8", "16"];
  const CHOICES: TimeSignature[] = [
    meterFields("common", "", ""),
    meterFields("cut", "", ""),
    ..."2/4 3/4 4/4 2/2 3/8 6/8 9/8 12/8 3/2 6/4"
      .split(" ")
      .map((text) => text.split("/"))
      .map(([count, unit]) => meterFields("numeric", count, unit)),
  ];
  const listed = $derived(CHOICES.some((time) => sameTime(time, value)));

  // The fields hold the one in force while it is not among the choices.
  let typed = $state<string | null>(null);
  let chosenUnit = $state<string | null>(null);
  const count = $derived(typed ?? (listed ? "" : value.meterCount));
  const unit = $derived(chosenUnit ?? (listed ? "4" : value.meterUnit));
  const valid = $derived(!count.trim() || meterValidOf("numeric", count));
  const entered = $derived(meterFields("numeric", count, unit));
  const enter = () => {
    if (count.trim() && valid) onchoose(entered);
  };
</script>

<div class="tiles four">
  {#each CHOICES as time (meterText(time))}
    {@const on = sameTime(time, value)}
    <button
      type="button"
      class="tile time"
      class:on
      aria-pressed={on}
      aria-label={meterText(time)}
      title={meterText(time)}
      onclick={() => {
        typed = chosenUnit = null;
        onchoose(time);
      }}
      >{#if time.meterSym}<MusicGlyph
          name={time.meterSym === "cut" ? "cut" : "common"}
        />{:else}<span class="fraction"
          ><span>{time.meterCount}</span><span>{time.meterUnit}</span></span
        >{/if}</button
    >
  {/each}
</div>
<form
  class="line other"
  onsubmit={(e) => {
    e.preventDefault();
    enter();
  }}
>
  <span>Other</span>
  <input
    class="ctl"
    class:bad={!valid}
    type="text"
    inputmode="numeric"
    value={count}
    aria-label="Beats"
    title="Beats per measure: the upper number."
    oninput={(e) => (typed = e.currentTarget.value)}
  />
  <span aria-hidden="true">/</span>
  <select
    class="ctl"
    value={unit}
    aria-label="Beat unit"
    title="The note value of a beat: the lower number."
    onchange={(e) => (chosenUnit = e.currentTarget.value)}
  >
    {#each UNITS as u (u)}<option value={u}>{u}</option>{/each}
  </select>
  <button
    type="submit"
    class="btn btn-small"
    disabled={!count.trim() || !valid || sameTime(entered, value)}
    title="Set this time signature">Set</button
  >
</form>
{#if !valid}<p class="problem">
    Enter a whole number of beats, at least 1.
  </p>{/if}

<style>
  .fraction {
    display: flex;
    flex-direction: column;
    align-items: center;
    font:
      700 15px/0.86 "Times New Roman",
      Times,
      serif;
  }
  .time {
    font-size: 20px;
  }
  .other .ctl {
    flex: 0 0 60px;
    min-width: 0;
  }
  .ctl.bad {
    border-color: var(--danger-line);
  }
</style>
