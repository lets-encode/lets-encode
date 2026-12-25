<!--
  A clef on five staff lines, on the line it sits on: the clefs of one shape
  differ in nothing else.
-->
<script lang="ts">
  import {
    GLYPHS,
    type MusicGlyphName,
  } from "$lib/components/MusicGlyph.svelte";

  let { glyph, line }: { glyph: MusicGlyphName | undefined; line: number } =
    $props();

  // The font has 1000 units to the height of a staff, 16 here.
  const SPACE = 4;
  const y = (n: number) => 9 + (5 - n) * SPACE;
</script>

<svg viewBox="0 0 30 34" aria-hidden="true" focusable="false">
  <path
    class="lines"
    d={[1, 2, 3, 4, 5].map((n) => `M0 ${y(n)}h30`).join("")}
    stroke="currentColor"
  />
  {#if glyph}
    <path
      transform="translate(9 {y(line)}) scale(0.016 -0.016)"
      d={GLYPHS[glyph].d}
      fill="currentColor"
    />
  {/if}
</svg>

<style>
  svg {
    width: 34px;
    height: 38px;
    overflow: visible;
  }
  .lines {
    stroke-width: 0.6;
    opacity: 0.55;
  }
</style>
