<!--
  A confirmation in place of the control that asked for it: the question,
  Cancel and the confirming button (danger, or soft where nothing is lost).
  `stacked` puts the question on its own line above the buttons, for a
  question longer than a few words; `ends` also puts Cancel at the left end of
  the row and the confirming button at the right, where the control stood that
  asked. The second click of a double click on that control confirms nothing.
  Rich text goes in `children`. Cancel takes the keyboard focus, which the control that asked had; the host gives it back.
  With `yields` it does so only when no other control has the focus by then.
-->
<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    question,
    children,
    confirm,
    onconfirm,
    oncancel,
    soft = false,
    disabled = false,
    stacked = false,
    ends = false,
    small = false,
    yields = false,
    waiting = false,
  }: {
    question?: string;
    /** The question as markup, in place of `question`. */
    children?: Snippet;
    /** The confirming button's label. */
    confirm: string;
    onconfirm: () => void;
    oncancel: () => void;
    soft?: boolean;
    disabled?: boolean;
    stacked?: boolean;
    /** The question on its own line, the buttons at both ends of the row. */
    ends?: boolean;
    /** Small buttons. */
    small?: boolean;
    /** The question comes after a wait: the focus stays where it has gone. */
    yields?: boolean;
    /** The answer is being worked on: the confirming button looks disabled and
        keeps the focus. */
    waiting?: boolean;
  } = $props();
</script>

<span class="ask" class:stacked={stacked || ends} class:ends>
  <span class="q"
    >{#if children}{@render children()}{:else}{question}{/if}</span
  >
  <span class="btns">
    <button
      type="button"
      class="btn"
      class:btn-small={small}
      onclick={oncancel}
      {@attach (el) => {
        const at = document.activeElement;
        if (!yields || !at || at === document.body)
          el.focus({ preventScroll: true });
      }}>Cancel</button
    >
    <button
      type="button"
      class="btn"
      class:btn-danger={!soft}
      class:btn-small={small}
      {disabled}
      aria-disabled={waiting}
      onclick={(e) => {
        if (e.detail < 2) onconfirm();
      }}>{confirm}</button
    >
  </span>
</span>

<style>
  .ask {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }
  .ask.stacked {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
  }
  .ask.ends {
    flex: 1;
    align-items: stretch;
  }
  .ends .btns {
    justify-content: space-between;
  }
  .q {
    font-size: 13px;
    color: var(--ink-soft);
  }
  .q :global(a) {
    color: var(--link);
  }
  .btns {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 6px;
  }
</style>
