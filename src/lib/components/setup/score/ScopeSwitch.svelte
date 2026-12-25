<!-- Whether a key or time signature is set for all staves or for single ones. -->
<script lang="ts">
  import type { SignScope } from "$lib/setup/score-surface.svelte.ts";

  let {
    scope,
    staves,
    onscope,
  }: {
    scope: SignScope;
    /** What the single staves are called: "This staff only", "Staves 3–5". */
    staves: string;
    onscope: (scope: SignScope) => void;
  } = $props();
</script>

<div class="seg wide" role="group" aria-label="Which staves">
  <button
    type="button"
    class:on={scope === "all"}
    aria-pressed={scope === "all"}
    onclick={() => onscope("all")}>All staves</button
  >
  <button
    type="button"
    class:on={scope === "staves"}
    aria-pressed={scope === "staves"}
    onclick={() => onscope("staves")}>{staves}</button
  >
</div>
