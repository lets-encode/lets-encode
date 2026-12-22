<!--
  The verdict controls of the review slot the viewer holds: Approve, Request
  changes and the note form a change request or an edit from review fills
  in. They sit in the side panel's footer of a task's own view, with Give
  back task (onabandon) at the row's start and Approve at its end. With
  `staffs` the note form has a staff field, which the host fills from a
  click on a staff or group (staffPick) and which leads the note when sent.
  Commands run through callbacks the host passes in.
-->
<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import type { CommandRunner } from "$lib/command-runner.svelte.ts";
  import type { FailComment, Result } from "$lib/commands.ts";
  import {
    MAX_ANCHOR_LENGTH,
    MAX_COMMENT_LENGTH,
  } from "$lib/campaign-submit.ts";
  import { pendingVerdicts } from "$lib/pending-verdicts.svelte.ts";
  import { keepUnsent, storeUnsent, takeUnsent } from "$lib/unsent-text.ts";
  import { auth } from "$lib/auth.svelte.ts";
  import AbandonButton from "./AbandonButton.svelte";

  let {
    repoId,
    task,
    sub,
    runner,
    prefill,
    measures = true,
    staffs = false,
    staffPick = null,
    asking = $bindable(false),
    approveBlock = null,
    instead,
    onvalidate,
    onreviewedit,
    onabandon,
  }: {
    /** The campaign's repository id; task ids repeat across campaigns. */
    repoId: number;
    task: string;
    /** The review slot the viewer holds. */
    sub: string;
    runner: CommandRunner;
    /** The anchor a fresh fail form opens with (page and measure range). */
    prefill: () => { page: string; m1: string; m2: string };
    /** The fail form asks for a measure range besides the page. */
    measures?: boolean;
    /** The fail form asks which staff or staves the request concerns. */
    staffs?: boolean;
    /** The staff or group the viewer last clicked, e.g. "3 (Violine I)" or
        "2–4 (brace)"; a new object for each click. */
    staffPick?: { text: string } | null;
    /** The note form is open. */
    asking?: boolean;
    /** Why Approve is not available yet (the host's own condition); null when it is. */
    approveBlock?: string | null;
    /** Shown in Approve's place while `approveBlock` holds (the host's way there). */
    instead?: Snippet;
    onvalidate: (
      sub: string,
      verdict: string,
      comment?: FailComment,
    ) => Promise<Result | null>;
    /** Switch the viewer's review to editing. */
    onreviewedit: (sub: string, comment: FailComment) => Promise<Result | null>;
    /** Give back the review. */
    onabandon: (sub: string) => void;
  } = $props();

  // A submission on this task still being processed (a claim or verdict):
  // the controls hold until it lands — a repeat would only be rejected.
  const processing = $derived(pendingVerdicts.taskProcessing(task, repoId));

  // The inline form a fail verdict or an edit from review fills in (its
  // mandatory comment).
  let failForm = $state<{
    body: string;
    staff: string;
    page: string;
    m1: string;
    m2: string;
  } | null>(null);

  $effect(() => {
    asking = failForm !== null;
  });
  // An open form is kept across a reload the app makes (unsent-text.ts) and
  // opens again with what was entered.
  const unsentKey = $derived(`fail:${repoId}/${task}/${sub}`);
  $effect(() => {
    const key = unsentKey;
    const kept = takeUnsent<NonNullable<typeof failForm>>(
      key,
      auth.user?.login ?? null,
    );
    if (kept) untrack(() => (failForm = kept));
    return keepUnsent(key, () => failForm);
  });
  // A click on a staff or group while the form is open fills the field.
  $effect(() => {
    const pick = staffPick;
    untrack(() => {
      if (pick && failForm) failForm.staff = pick.text;
    });
  });
  /** The note with its staff in front: "Staff 3 (Violine I): …". A field
      typed starting with a word is put in front as it is. */
  function withStaff(staff: string, body: string): string {
    const s = staff.trim();
    if (!s) return body;
    const lead = /^\d/.test(s)
      ? `${/^\d+\s*[–-]\s*\d/.test(s) ? "Staves" : "Staff"} ${s}`
      : s;
    return `${lead}: ${body}`;
  }
  const uid = $props.id();
  // The note as sent, staff in front, is what the length limit applies to.
  const noteLength = $derived(
    failForm ? withStaff(failForm.staff, failForm.body).length : 0,
  );
  const staffLength = $derived(
    failForm ? withStaff(failForm.staff, "").length : 0,
  );
  const noteTooLong = $derived(noteLength > MAX_COMMENT_LENGTH);
  // An open change request holds Approve.
  const approveHeld = $derived(
    approveBlock ??
      (failForm ? "Send or cancel the change request first." : null),
  );

  async function submitFail(edit: boolean) {
    if (!failForm || !failForm.body.trim() || noteTooLong) return;
    const form = failForm;
    const comment = {
      body: withStaff(form.staff, form.body),
      page: form.page.trim(),
      measure_start: form.m1.trim(),
      measure_end: form.m2.trim(),
    };
    const stop = reopenWhenRejected(form, edit ? "review-edit" : "validate");
    const result = edit
      ? await onreviewedit(sub, comment)
      : await onvalidate(sub, "fail", comment);
    if (result?.ok) failForm = null;
    if (!result?.ok || !(result.background || result.outcome === "pending"))
      stop();
  }

  let mounted = true;
  $effect(() => () => {
    mounted = false;
  });
  // A change request still being processed: its form opens again with what
  // was entered when the submission is rejected, so it can be sent again. The
  // view can be left by then (a verdict leads to the campaign), so this goes
  // on without the component and stores the form for the next one. A failed
  // run is not a verdict: the submission is followed on until decided.
  // Returns the function that ends it.
  function reopenWhenRejected(
    form: NonNullable<typeof failForm>,
    kind: "validate" | "review-edit",
  ): () => void {
    const sent = { repoId, task, sub, key: unsentKey };
    const content = $state.snapshot(form);
    const account = auth.user?.login;
    const stop = pendingVerdicts.onSettled((entry) => {
      if (
        entry.runFailed ||
        entry.repoId !== sent.repoId ||
        entry.key.kind !== kind ||
        entry.key.task !== sent.task ||
        (entry.key.sub ?? "") !== sent.sub
      )
        return;
      if (entry.state === "rejected") {
        if (mounted && !failForm) failForm = content;
        else if (!mounted && account) storeUnsent(sent.key, account, content);
      }
      if (entry.state !== "timeout") stop();
    });
    return stop;
  }
</script>

<div class="ractions">
  <AbandonButton
    review
    disabled={runner.busy || processing}
    onabandon={() => onabandon(sub)}
  />
  <span class="rverdict">
    {#if approveBlock !== null && instead}
      <span class="approve instead">{@render instead()}</span>
    {:else}
      <button
        type="button"
        class="btn btn-primary btn-finish approve"
        onclick={() => onvalidate(sub, "pass")}
        disabled={runner.busy || processing || approveHeld !== null}
        title={approveHeld ?? "Approve the submitted work."}>Approve</button
      >
    {/if}
    <button
      type="button"
      class="btn btn-danger failbtn"
      class:on={!!failForm}
      onclick={() =>
        (failForm = failForm ? null : { body: "", staff: "", ...prefill() })}
      disabled={runner.busy || processing}
      title={failForm
        ? "Close the change request without sending it."
        : "Ask for changes — a request carries a note saying what needs to change."}
      ><!-- Both labels share one grid cell, so the button keeps the width
        of the longer one. --><span
        class="faillabel"
        ><span class:off={!!failForm}>Request changes</span><span
          class:off={!failForm}>Cancel request</span
        ></span
      ></button
    >
  </span>
  {#if failForm}
    <div class="failform">
      <textarea
        class="ctl"
        rows="3"
        bind:value={failForm.body}
        aria-label="What needs to change"
        placeholder="What needs to change? (required)"
        aria-describedby={noteLength >= MAX_COMMENT_LENGTH * 0.9
          ? `${uid}-count`
          : undefined}
        maxlength={MAX_COMMENT_LENGTH - staffLength}
      ></textarea>
      <!-- The count shows once the note nears the limit. -->
      {#if noteLength >= MAX_COMMENT_LENGTH * 0.9}
        <span
          id={`${uid}-count`}
          class="hint"
          class:hint-err={noteTooLong}
          aria-live="polite">{noteLength}/{MAX_COMMENT_LENGTH} characters</span
        >
      {/if}
      <div class="failform-anchor">
        <label
          >p. <input
            class="ctl"
            size="3"
            maxlength={MAX_ANCHOR_LENGTH}
            bind:value={failForm.page}
          /></label
        >
        {#if staffs}
          <label
            >staff <input
              class="ctl staffin"
              bind:value={failForm.staff}
              placeholder="click a staff or group"
              title="Click a staff on the page or in the summary, or a brace or bracket in the summary, to fill this in. It is put in front of the note."
            /></label
          >
        {/if}
        {#if measures}
          <label
            >m. <input
              class="ctl"
              size="4"
              maxlength={MAX_ANCHOR_LENGTH}
              bind:value={failForm.m1}
              placeholder="from"
            /></label
          >
          <label
            >– <input
              class="ctl"
              size="4"
              maxlength={MAX_ANCHOR_LENGTH}
              bind:value={failForm.m2}
              placeholder="to"
            /></label
          >
        {/if}
      </div>
      <p class="editnote">
        Edit yourself gives you the task to edit. Your edit is then reviewed by
        someone else.
      </p>
      <div class="failacts">
        <button
          type="button"
          class="btn btn-small"
          onclick={() => submitFail(true)}
          disabled={runner.busy ||
            !failForm.body.trim() ||
            noteTooLong ||
            processing}
          title="Requests changes with this note and gives you the task to edit. Your edit is then reviewed by someone else."
          >Edit yourself</button
        >
        <button
          type="button"
          class="btn btn-small btn-danger"
          onclick={() => submitFail(false)}
          disabled={runner.busy ||
            !failForm.body.trim() ||
            noteTooLong ||
            processing}
          title="Sends the change request with this note.">Send request</button
        >
      </div>
    </div>
  {/if}
</div>

<style>
  /* Give back task at the start, Request changes and then Approve at the
     end, as the editor's footer ends with its step's button. A footer
     narrower than the three at full size (PANEL_MIN_REVIEW), as on a phone,
     keeps them on one line with less padding, then smaller text. */
  .ractions {
    flex-basis: 100%;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    container: ractions / inline-size;
  }
  .rverdict {
    display: flex;
    gap: 6px;
    margin-left: auto;
  }
  .approve {
    order: 2;
  }
  /* The host's button in Approve's place. */
  .instead {
    display: inline-flex;
  }
  @container ractions (max-width: 351px) {
    .rverdict {
      gap: 6px;
    }
    .ractions :global(.btn) {
      padding-inline: 10px;
    }
  }
  @container ractions (max-width: 322px) {
    .ractions :global(.btn) {
      padding-inline: 6px;
      font-size: 11.5px;
    }
  }
  /* The open fail form keeps its trigger tinted, still an outline. */
  .failbtn.on {
    background: var(--danger-bg);
    border-color: var(--danger);
  }
  .faillabel {
    display: inline-grid;
  }
  .faillabel > span {
    grid-area: 1 / 1;
    text-align: center;
  }
  .faillabel > .off {
    visibility: hidden;
  }
  .failform {
    order: -1;
    flex-basis: 100%;
    border: 1px solid var(--danger-line);
    border-radius: 10px;
    padding: 10px 12px;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    background: var(--danger-wash);
  }
  .failform textarea {
    height: auto;
    padding: 7px 10px;
    resize: vertical;
  }
  .editnote {
    margin: 0;
    font-size: 11.5px;
    color: var(--ink-soft);
  }
  .failform-anchor {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 11.5px;
    color: var(--ink-soft);
    flex-wrap: wrap;
  }
  /* The height of the selection panel's number field; on a coarse pointer
     the compact control's 32px. */
  .failform-anchor input {
    width: 4.2em;
    height: 28px;
    padding-block: 2px;
  }
  @media (pointer: coarse) {
    .failform-anchor input {
      height: 32px;
    }
  }
  .failacts {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
  }
  .failform-anchor .staffin {
    width: 12em;
  }
</style>
