<!-- The undo and redo buttons of an editor's toolbar. -->
<script module lang="ts">
  /** An editor's steps back and forward. */
  export interface UndoHistory {
    undo: () => void;
    redo: () => void;
    canUndo: boolean;
    canRedo: boolean;
  }
</script>

<script lang="ts">
  import Icon from "./Icon.svelte";

  let { history }: { history: UndoHistory } = $props();
</script>

<button
  type="button"
  class="tbtn tbtn-icon"
  onclick={() => history.undo()}
  disabled={!history.canUndo}
  aria-label="Undo"
  title="Undo the last change (Ctrl/Cmd+Z)"><Icon name="undo" /></button
>
<button
  type="button"
  class="tbtn tbtn-icon"
  onclick={() => history.redo()}
  disabled={!history.canRedo}
  aria-label="Redo"
  title="Redo (Ctrl/Cmd+Shift+Z)"><Icon name="redo" /></button
>
