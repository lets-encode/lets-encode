<!--
  The button to the next segment not opened yet, or to the next part or page of
  the open one, in the place of the submission or the approval, which wait until
  all were shown.
-->
<script lang="ts">
  let {
    segment,
    action,
    until = "segment has been opened",
  }: {
    segment: { label: string; go: () => void };
    /** What waits for the last segment. */
    action: "Submission" | "Approve";
    /** What it waits for: every … */
    until?: string;
  } = $props();
</script>

<button
  type="button"
  class="btn segnext"
  onclick={segment.go}
  title={`Go on to ${segment.label}. ${action} is available once every ${until}.`}
  ><span>Next: {segment.label}</span></button
>

<style>
  /* A long name is cut off, not the button's row. */
  .segnext {
    min-width: 0;
    max-width: 210px;
    margin-left: auto;
  }
  .segnext span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
