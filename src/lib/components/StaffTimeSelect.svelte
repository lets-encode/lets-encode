<!--
  A staff's time signature: the one it follows, the score's or in a change the
  one it had before, unless one is chosen for the staff alone.
-->
<script lang="ts">
  import { sameTime, type TimeSignature } from "$lib/mei-facsimile.ts";
  import { staffTimeChoices } from "$lib/setup/score-def.ts";
  import { meterText } from "$lib/setup/setup-text.ts";

  let {
    value,
    followed,
    score,
    name,
    onchange,
  }: {
    /** The time signature chosen for the staff alone; undefined for none. */
    value: TimeSignature | undefined;
    /** The one the staff has without its own. */
    followed: TimeSignature;
    score: TimeSignature;
    /** The staff's name for the control's accessible name. */
    name: string;
    /** Called with the one chosen for the staff alone, or undefined for the one
        it follows. */
    onchange: (value: TimeSignature | undefined) => void;
  } = $props();

  const own = $derived(value && !sameTime(value, followed) ? value : null);
  const asBefore = $derived(!sameTime(followed, score));
  const choices = $derived(
    [...staffTimeChoices(score), ...(own ? [own] : [])].filter(
      (time, i, all) =>
        !sameTime(time, followed) &&
        !sameTime(time, score) &&
        all.findIndex((t) => sameTime(t, time)) === i,
    ),
  );
  const optionText = (time: TimeSignature) =>
    time.meterSym === "common"
      ? "C common time"
      : time.meterSym === "cut"
        ? "¢ cut time"
        : meterText(time);

  function choose(text: string) {
    onchange([score, ...choices].find((time) => meterText(time) === text));
  }
</script>

<select
  class="ctl time"
  value={own ? meterText(own) : ""}
  onchange={(e) => choose((e.target as HTMLSelectElement).value)}
  aria-label={`${name}: time signature`}
  title={own
    ? "The time signature of this staff, chosen for it alone."
    : asBefore
      ? "The time signature of this staff: the one it had before."
      : "The time signature of this staff: the score's."}
>
  <optgroup label={asBefore ? "As before" : "As the score"}>
    <option value="">{optionText(followed)}</option>
  </optgroup>
  {#if asBefore}
    <optgroup label="As the score">
      <option value={meterText(score)}>{optionText(score)}</option>
    </optgroup>
  {/if}
  <optgroup label="This staff only">
    {#each choices as time (meterText(time))}
      <option value={meterText(time)}>{optionText(time)}</option>
    {/each}
  </optgroup>
</select>
