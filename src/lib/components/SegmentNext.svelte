<!--
  The button to the next segment not opened yet, or to the next part or page of
  the open one, in the place of the submission or the approval, which wait until
  all were shown. In Approve's place, whose width is fixed (ReviewActions), it
  reads "Next".
-->
<script lang="ts">
  let {
    segment,
    action,
    until = "page was shown",
  }: {
    segment: { label: string; name?: string; go: () => void };
    /** What waits for the last segment. */
    action: "Submission" | "Approve";
    /** What it waits for: every … */
    until?: string;
  } = $props();
</script>

<button
  type="button"
  class="btn segnext"
  aria-label={`Next: ${segment.label}`}
  onclick={segment.go}
  title={`Go on to ${segment.name ?? segment.label}. You can ${action === "Approve" ? "approve" : "submit"} once every ${until}.`}
  ><span>{action === "Approve" ? "Next" : `Next: ${segment.label}`}</span
  ></button
>

<style>
  /* A long name is cut off, not the button's row. */
  .segnext {
    min-width: 0;
    max-width: 210px;
  }
  .segnext span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
