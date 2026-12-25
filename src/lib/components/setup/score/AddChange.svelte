<!-- The number of the measure at which the key or time signature changes. -->
<script lang="ts">
  let {
    onenter,
  }: {
    /** Shows the measure with this number; false where there is none. */
    onenter: (label: string) => boolean;
  } = $props();

  let label = $state("");
  let missing = $state("");
</script>

<form
  onsubmit={(e) => {
    e.preventDefault();
    if (label.trim() && !onenter(label)) missing = label.trim();
  }}
>
  <label for="change-measure">Measure</label>
  <input
    id="change-measure"
    class="ctl number"
    class:bad={!!missing}
    type="text"
    autocomplete="off"
    bind:value={label}
    oninput={() => (missing = "")}
    {@attach (field: HTMLInputElement) => field.focus({ preventScroll: true })}
  />
  <button type="submit" class="btn btn-small" disabled={!label.trim()}
    >Show</button
  >
</form>
{#if missing}<p class="problem" role="alert">
    There is no measure {missing} in this movement.
  </p>{/if}
<p class="hint">Or click the measure on the page.</p>

<style>
  form {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .number {
    flex: 1;
    min-width: 0;
  }
  .number.bad {
    border-color: var(--danger-line);
  }
</style>
