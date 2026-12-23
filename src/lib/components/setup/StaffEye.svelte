<!--
  Hides a staff in the preview of the score definition, or shows it again:
  pressed while the staff is shown. The last staff shown cannot be hidden.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import type { SetupModel } from "$lib/setup/setup-model.svelte.ts";

  let {
    model,
    i,
    small = true,
  }: {
    model: SetupModel;
    /** The staff's place, 0-based. */
    i: number;
    /** The size of a button on a row. */
    small?: boolean;
  } = $props();

  const shown = $derived(!model.hiddenStaves.includes(i));
  const last = $derived(
    shown && model.hiddenStaves.length === model.staves.length - 1,
  );
</script>

<button
  type="button"
  class="btn btn-icon"
  class:btn-small={small}
  class:on={shown}
  aria-pressed={shown}
  disabled={last}
  onclick={(e) => {
    e.stopPropagation();
    model.toggleStaff(i);
  }}
  aria-label={`Show staff ${i + 1} in the preview`}
  title={last
    ? "One staff stays in the preview"
    : "Show or hide this staff in the preview only"}><Icon name="eye" /></button
>
