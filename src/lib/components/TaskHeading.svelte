<!--
  A task box's heading: the task's description and scope as the title, the
  piece and, where given, the task id on the line below. The piece title is
  shown in full, up to three lines: the panel is where a touch screen reads
  it. The piece dot takes --zone from the surrounding box.
-->
<script lang="ts">
  let {
    description,
    scope = "",
    piece,
    task,
  }: {
    /** What the task asks for ("Encode", "Score definition", …). */
    description: string;
    /** The segment the task covers ("Movement 1 · Section 2"); '' for the whole
        piece. */
    scope?: string;
    /** The display name of the task's piece; '' while unknown. */
    piece: string;
    /** The task id; '' leaves it out. */
    task: string;
  } = $props();

  // A number stays on the line of its word: "Section 1".
  const scopeText = $derived(scope.replace(/ (?=\d)/g, "\u00a0"));
</script>

<div class="taskheading">
  <h3 class="sectitle name">
    {description}{#if scope}<span class="scope">{` · ${scopeText}`}</span>{/if}
  </h3>
  <div class="pieceline">
    {#if piece}
      <span class="piecedot dot"></span>
      <span class="pname" title={piece}>{piece}</span>
    {/if}
    {#if task}
      <code class="tid">{task}</code>
    {/if}
  </div>
</div>

<style>
  .taskheading {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .name {
    line-height: 1.25;
  }
  .scope {
    color: var(--ink-soft);
  }
  .pieceline {
    display: flex;
    align-items: baseline;
    gap: 6px;
    min-width: 0;
    font-size: 12px;
    color: var(--ink-soft);
  }
  .dot {
    background: var(--zone, var(--ink-faint));
  }
  .pname {
    min-width: 0;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .tid {
    margin-left: auto;
    flex: none;
    font: 400 10.5px var(--mono);
    color: var(--ink-soft);
  }
</style>
