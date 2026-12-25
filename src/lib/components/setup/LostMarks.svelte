<!--
  What the choice of staves changes in a piece with an uploaded encoding, each
  line with a button that shows its measure.
-->
<script lang="ts">
  import type { AlignmentProblem } from "$lib/align/problems.ts";

  let {
    changes,
    onshow,
  }: {
    changes: AlignmentProblem[];
    /** Show the measure with this index in the score. */
    onshow: (measure: number) => void;
  } = $props();
</script>

<p class="setup-grouphead">Marks that change</p>
<ul>
  {#each changes as change (change.text)}
    <li title={change.title}>
      <span>{change.text}</span>
      {#if change.measures.length}
        <button
          type="button"
          class="btn btn-small"
          onclick={() => onshow(change.measures[0])}
          aria-label={`Show the first measure: ${change.text}`}>Show</button
        >
      {/if}
    </li>
  {/each}
</ul>

<style>
  ul {
    list-style: none;
    margin: 6px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  li {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
    font-size: 13px;
  }
  span {
    flex: 1;
    min-width: 0;
  }
</style>
