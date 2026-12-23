<!--
  Below the staves of a piece with an uploaded encoding: the encoding's staves
  not used in the movement, and what the choice of staves changes, each line
  with a button that shows its measure. Read-only without `canEdit`.
-->
<script lang="ts">
  import {
    encodingStaffText,
    type EncodingStaves,
  } from "$lib/setup/encoding-staves.svelte.ts";
  import { MAX_STAVES } from "$lib/setup/score-def.ts";
  import UnusedStaves from "./UnusedStaves.svelte";

  let {
    encoding,
    canEdit,
    count,
    onshow,
  }: {
    encoding: EncodingStaves;
    canEdit: boolean;
    /** The number of the movement's staves. */
    count: number;
    /** Show the measure with this index in the score. */
    onshow: (measure: number) => void;
  } = $props();
</script>

<section class="encsec on-tint">
  <p class="setup-grouphead">Not used</p>
  <UnusedStaves
    staves={encoding.unused.map(({ n, staff, defined }) => ({
      n,
      text: encodingStaffText(n, staff.label),
      note: defined
        ? undefined
        : "The encoding writes this staff in the movement, but its score definition there does not list it.",
    }))}
    all="Every staff of the encoding is in the list."
    onuse={canEdit ? (n) => encoding.use(n) : undefined}
    disabled={count >= MAX_STAVES}
    useTitle="Put this staff back into the list"
    useName={(n) => `Use encoding staff ${n}`}
  />
</section>
{#if encoding.changes.length}
  <section class="encsec on-tint">
    <p class="setup-grouphead">Marks that change</p>
    <ul class="changes">
      {#each encoding.changes as change (change.text)}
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
  </section>
{/if}

<style>
  /* Each on the panel's slate band, over the panel's full width. */
  .encsec {
    margin-inline: -16px;
    padding: 12px 16px;
    background: var(--bg-alt);
    border-top: 1px solid var(--line);
  }
  .encsec .setup-grouphead {
    margin-bottom: 6px;
  }
  .encsec + .encsec {
    margin-top: 0;
  }
  .changes {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .changes li {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
    font-size: 13px;
  }
  .changes span {
    flex: 1;
    min-width: 0;
  }
</style>
