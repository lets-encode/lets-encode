<!-- The key signatures to choose from, as a staff is written in them. -->
<script lang="ts">
  import { KEY_SIGNATURES } from "$lib/staff-edit.ts";

  let {
    value,
    onchoose,
  }: { value: string; onchoose: (keysig: string) => void } = $props();

  const [none, ...keys] = KEY_SIGNATURES;
</script>

{#snippet tile(key: { value: string; label: string })}
  <button
    type="button"
    class="tile"
    class:on={value === key.value}
    aria-pressed={value === key.value}
    onclick={() => onchoose(key.value)}>{key.label}</button
  >
{/snippet}

<div class="tiles seven">
  {#each keys as key (key.value)}{@render tile(key)}{/each}
</div>
<div class="tiles">{@render tile(none)}</div>
