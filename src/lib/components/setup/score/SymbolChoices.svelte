<!-- Joining staves: with a brace or a bracket, or why they cannot be joined. -->
<script lang="ts">
  import MusicGlyph from "$lib/components/MusicGlyph.svelte";

  let {
    problem,
    onchoose,
  }: {
    problem: string | null;
    onchoose: (symbol: "brace" | "bracket") => void;
  } = $props();
</script>

<div class="tiles two">
  <button
    type="button"
    class="tile"
    disabled={!!problem}
    title="The staves of one instrument, like a piano, or of a pair, like Horn 1 and 2."
    onclick={() => onchoose("brace")}
    ><span class="symbol"><MusicGlyph name="brace" /></span><small>Brace</small
    ></button
  >
  <button
    type="button"
    class="tile"
    disabled={!!problem}
    title="A section, like the woodwinds or the strings."
    onclick={() => onchoose("bracket")}
    ><span class="symbol"><MusicGlyph name="bracket" /></span><small
      >Bracket</small
    ></button
  >
</div>
{#if problem}<p class="problem">{problem}</p>{/if}

<style>
  .symbol {
    display: flex;
    align-items: center;
    height: 28px;
    font-size: 18px;
  }
</style>
