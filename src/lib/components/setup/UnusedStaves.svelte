<!--
  The staves of an uploaded encoding that no staff of the score takes its
  music from, each with a button that takes it back: in the score definition
  task (StaffList) and in the encoding alignment of a piece divided by page
  (AlignStaves). Read-only without `onuse`.
-->
<script lang="ts">
  let {
    staves,
    all = "",
    onuse,
    disabled = false,
    useTitle = "",
    useName,
  }: {
    /** Per staff its number in the encoding, its text and what there is to
        say about it. */
    staves: { n: number; text: string; note?: string }[];
    /** The line shown when every staff is used. */
    all?: string;
    onuse?: (n: number) => void;
    disabled?: boolean;
    useTitle?: string;
    /** The button's accessible name. */
    useName?: (n: number) => string;
  } = $props();
</script>

{#if staves.length}
  <ul class="unused">
    {#each staves as { n, text, note } (n)}
      <li>
        <span class="utext" title={note}
          >{text}{#if note}<span class="unote">without a definition here</span
            >{/if}</span
        >
        {#if onuse}
          <button
            type="button"
            class="btn btn-small"
            onclick={() => onuse(n)}
            {disabled}
            aria-label={useName?.(n)}
            title={useTitle}>Use</button
          >
        {/if}
      </li>
    {/each}
  </ul>
{:else if all}
  <p class="note small">{all}</p>
{/if}

<style>
  .unused {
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
  }
  .utext {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .unote {
    display: block;
    font-size: 12px;
    color: var(--ink-soft);
  }
</style>
