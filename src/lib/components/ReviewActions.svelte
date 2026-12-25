<!--
  The verdict controls of the review slot the viewer holds: Approve, Request
  changes and the note form a change request or an edit from review fills
  in. They sit in the side panel's footer of a task's own view, with Give
  back task (onabandon) at the row's start and Approve at its end. With
  `staffs` the note form has a staff field, which the host fills from a
  click on a staff or group (staffPick), or with the one selected when the form
  opens (prefill), and which leads the note when sent. The
  page and the measures follow the selection (measurePick) until they are typed.
  In a task with a step per segment (`places`) the form holds a note for each:
  it shows that of the open segment, and all are sent as one request.
  Commands run through callbacks the host passes in.
-->
<script lang="ts">
  import { onDestroy, tick, untrack, type Snippet } from "svelte";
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
  import ConfirmInline from "./ConfirmInline.svelte";

  let {
    repoId,
    task,
    sub,
    runner,
    prefill,
    measures = true,
    staffs = false,
    staffHint = "",
    staffPick = null,
    measurePick = null,
    asking = $bindable(false),
    places = [],
    place = "",
    noted = $bindable([]),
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
    /** The anchor a fresh fail form opens with: page, measure range and the
        selected staff. */
    prefill: () => { page: string; m1: string; m2: string; staff?: string };
    /** The fail form asks for a measure range besides the page. */
    measures?: boolean;
    /** The fail form asks which staff or staves the request concerns. */
    staffs?: boolean;
    /** How a click fills the staff field, where only staves can be clicked. */
    staffHint?: string;
    /** The staff or group the viewer last clicked, e.g. "3 (Violine I)" or
        "2–4 (brace)", with its page where the staff belongs to one; a new
        object for each click. */
    staffPick?: { text: string; page?: string } | null;
    /** The selected measure, or box, with its page; a new object for each
        selection. */
    measurePick?: { page: string; m1: string; m2?: string } | null;
    /** The note form is open. */
    asking?: boolean;
    /** The task's segments, each of which takes a note of its own; empty in
        other tasks. */
    places?: { id: string; label: string }[];
    /** The open segment's id. */
    place?: string;
    /** The segments with a note in the open form. */
    noted?: string[];
    /** Why Approve is not available yet (the host's own condition); null when it is. */
    approveBlock?: string | null;
    /** Shown in Approve's place while `approveBlock` holds (the host's way there). */
    instead?: Snippet;
    onvalidate: (
      sub: string,
      verdict: string,
      comments?: FailComment[],
    ) => Promise<Result | null>;
    /** Switch the viewer's review to editing. */
    onreviewedit: (sub: string, comment: FailComment) => Promise<Result | null>;
    /** Give back the review. */
    onabandon: (sub: string) => void;
  } = $props();

  // A submission on this task still being processed (a claim or verdict):
  // the controls hold until it lands — a repeat would only be rejected.
  const processing = $derived(pendingVerdicts.taskProcessing(task, repoId));

  /** A note of the form a fail verdict or an edit from review fills in. */
  interface Note {
    body: string;
    staff: string;
    page: string;
    m1: string;
    m2: string;
    /** The page or a measure was typed: the selection no longer sets them. */
    typed?: boolean;
  }
  // The open form's notes, by segment ("" in a task without segments).
  let notes = $state<Record<string, Note> | null>(null);
  const newNote = (): Note => ({ body: "", staff: "", ...prefill() });
  // Another segment opened while the form is open gets a note of its own.
  $effect.pre(() => {
    if (notes && !notes[place]) notes[place] = newNote();
  });
  // The note shown.
  const failForm = $derived(notes?.[place] ?? null);
  // The notes with text, in the order of the segments.
  const written = $derived.by(() => {
    const held = notes ?? {};
    const order = places.length ? places.map((p) => p.id) : [""];
    return order.flatMap((id) =>
      held[id]?.body.trim() ? [{ id, note: held[id] }] : [],
    );
  });
  const others = $derived(
    places.filter((p) => p.id !== place && written.some((w) => w.id === p.id)),
  );

  $effect(() => {
    asking = notes !== null;
  });
  $effect(() => {
    noted = places.length ? written.map((w) => w.id) : [];
  });
  // An open form is kept across a reload the app makes and while the page is
  // read anew (unsent-text.ts), and opens again with what was entered.
  const unsentKey = $derived(`notes:${repoId}/${task}/${sub}`);
  $effect(() => {
    const key = unsentKey;
    const kept = takeUnsent<Record<string, Note>>(
      key,
      auth.user?.login ?? null,
    );
    if (kept) untrack(() => (notes = kept));
    return keepUnsent(key, () => notes);
  });
  // A request on its way, or accepted, is no unsent text; reopenWhenRejected
  // brings back a refused one.
  const underWay = () =>
    pendingVerdicts.entries.some(
      ({ key, repoId: campaign, state }) =>
        campaign === repoId &&
        key.task === task &&
        (key.sub ?? "") === sub &&
        (key.kind === "validate" || key.kind === "review-edit") &&
        state !== "rejected" &&
        state !== "timeout",
    );
  onDestroy(() => {
    if (!underWay()) storeUnsent(unsentKey, auth.user?.login ?? null, notes);
  });
  // A click on a staff or group while the form is open fills the field; one
  // from before the form was shown does not.
  let filled = untrack(() => staffPick);
  $effect(() => {
    const pick = staffPick;
    if (pick === filled) return;
    filled = pick;
    untrack(() => {
      if (!pick || !failForm) return;
      failForm.staff = pick.text;
      if (pick.page) failForm.page = pick.page;
    });
  });
  // Another measure starts a range of its own.
  $effect(() => {
    const pick = measurePick;
    untrack(() => {
      if (
        pick &&
        failForm &&
        !failForm.typed &&
        (pick.page !== failForm.page || pick.m1 !== failForm.m1)
      )
        Object.assign(failForm, { m2: "" }, pick);
    });
  });
  // Where the host asks for another anchor (measures or staves), a note
  // without text takes the one of the place now open. A written note keeps its
  // own, whose fields stay shown.
  let asked = untrack(() => measures);
  $effect(() => {
    if (measures === asked) return;
    asked = measures;
    untrack(() => {
      if (notes && failForm && !failForm.body.trim()) notes[place] = newNote();
    });
  });
  let noteField = $state<HTMLTextAreaElement>();
  let failButton = $state<HTMLButtonElement>();
  // A text of the form is asked about before it is thrown away.
  let discarding = $state(false);
  /** Opens the note form, or goes on in the open one. */
  export async function openForm() {
    if (!notes && (runner.busy || processing)) return;
    notes ??= { [place]: newNote() };
    await tick();
    noteField?.focus();
  }
  async function closeForm() {
    notes = null;
    await tick();
    failButton?.focus();
  }
  $effect(() => {
    if (!written.length) discarding = false;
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
  const lengthOf = (note: Note) => withStaff(note.staff, note.body).length;
  const noteLength = $derived(failForm ? lengthOf(failForm) : 0);
  const staffLength = $derived(
    failForm ? withStaff(failForm.staff, "").length : 0,
  );
  const noteTooLong = $derived(noteLength > MAX_COMMENT_LENGTH);
  // An open change request holds Approve.
  const approveHeld = $derived(
    approveBlock ?? (notes ? "Send or cancel the change request first." : null),
  );
  // Nothing can be sent now.
  const sendHeld = $derived(
    runner.busy ||
      processing ||
      written.length === 0 ||
      written.some((w) => lengthOf(w.note) > MAX_COMMENT_LENGTH),
  );

  async function submitFail(edit: boolean) {
    if (!notes || sendHeld) return;
    const comments = written.map(({ note }) => ({
      body: withStaff(note.staff, note.body),
      page: note.page.trim(),
      measure_start: note.m1.trim(),
      measure_end: note.m2.trim(),
    }));
    const key = unsentKey;
    // Refused before the result of sending it came back.
    let refused = false;
    const stop = reopenWhenRejected(
      notes,
      edit ? "review-edit" : "validate",
      () => (refused = true),
    );
    const result = edit
      ? await onreviewedit(sub, comments[0])
      : await onvalidate(sub, "fail", comments);
    if (result?.ok && !refused) {
      notes = null;
      // The page was left, or read anew, before the result came back.
      if (!mounted) takeUnsent(key, auth.user?.login ?? null);
    }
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
    form: Record<string, Note>,
    kind: "validate" | "review-edit",
    onrefused: () => void,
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
        onrefused();
        if (mounted && !notes) notes = content;
        else if (!mounted) storeUnsent(sent.key, account ?? null, content);
      }
      if (entry.state !== "timeout") stop();
    });
    return stop;
  }
</script>

<div class="ractions">
  {#if failForm}
    <div class="failform">
      {#if places.length > 1}
        <p class="failplace">
          What to change in <b
            >{places.find((p) => p.id === place)?.label ?? ""}</b
          >
        </p>
      {/if}
      <textarea
        class="ctl"
        rows="3"
        bind:this={noteField}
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
      <div
        class="failform-anchor"
        oninput={(e) => {
          if (!(e.target as Element).matches(".staffin")) failForm.typed = true;
        }}
      >
        <label
          >Page <input
            class="ctl"
            size="3"
            maxlength={MAX_ANCHOR_LENGTH}
            bind:value={failForm.page}
          /></label
        >
        {#if staffs || failForm.staff}
          <label class="stafflabel"
            >Staff <input
              class="ctl staffin"
              bind:value={failForm.staff}
              placeholder={staffHint
                ? "click a staff"
                : "click a staff or group"}
              title={`${staffHint || "Click a staff in the preview or in the list, or a group in the list, to fill this in."} It is put in front of the text.`}
            /></label
          >
        {/if}
        {#if measures || failForm.m1 || failForm.m2}
          <label
            >Measure <input
              class="ctl"
              size="4"
              maxlength={MAX_ANCHOR_LENGTH}
              bind:value={failForm.m1}
            /></label
          >
          <label
            >to <input
              class="ctl"
              size="4"
              maxlength={MAX_ANCHOR_LENGTH}
              bind:value={failForm.m2}
            /></label
          >
        {/if}
      </div>
      {#if others.length}
        <p class="editnote">
          Also requested for: {others.map((p) => p.label).join(", ")}.
        </p>
      {/if}
      {#if discarding}
        <ConfirmInline
          question={written.length > 1
            ? "Discard the texts of this change request?"
            : "Discard the text of this change request?"}
          confirm="Discard"
          stacked
          small
          onconfirm={closeForm}
          oncancel={() => {
            discarding = false;
            noteField?.focus();
          }}
        />
      {:else}<div class="failacts">
          <button
            type="button"
            class="btn btn-small edityourself"
            onclick={() => submitFail(true)}
            disabled={sendHeld || written.length > 1}
            title={written.length > 1
              ? "Available for a request on one segment only."
              : "Sends the request and gives you the task to edit. Your version is then reviewed again."}
            >Edit yourself</button
          >
          <button
            type="button"
            class="btn btn-small"
            onclick={() => (written.length ? (discarding = true) : closeForm())}
            title="Close the change request without sending it.">Cancel</button
          >
          <button
            type="button"
            class="btn btn-small btn-danger"
            onclick={() => submitFail(false)}
            disabled={sendHeld}
            title={written.length > 1
              ? "Sends one change request for all these segments."
              : "Sends the change request."}>Send request</button
          >
        </div>{/if}
    </div>
  {/if}
  <AbandonButton
    review
    disabled={runner.busy || processing}
    onabandon={() => onabandon(sub)}
  />
  <button
    type="button"
    class="btn btn-danger"
    bind:this={failButton}
    onclick={openForm}
    disabled={runner.busy || processing || !!notes}
    title={notes
      ? "Send or cancel the change request first."
      : "Ask for changes and say what needs to change."}>Request changes</button
  >
  <!-- Of one width, whatever stands in it, so Request changes keeps its
         place. -->
  {#if approveBlock !== null && instead}
    <span class="slot">{@render instead()}</span>
  {:else}
    <button
      type="button"
      class="btn btn-primary btn-finish slot"
      onclick={() => onvalidate(sub, "pass")}
      disabled={runner.busy || processing || approveHeld !== null}
      title={approveHeld ?? "Approve the submitted work."}>Approve</button
    >
  {/if}
</div>

<style>
  /* A grid that does not wrap: Give back task at the start, Request changes and
     then Approve, or the host's button in its place, at the end. A footer
     narrower than the three at full size, as in the narrowest panel, keeps them
     on one line with less padding, then smaller text. */
  .ractions {
    container: ractions / inline-size;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 8px 6px;
    white-space: nowrap;
  }
  .ractions > :global(.btn) {
    justify-self: start;
  }
  .failform,
  .ractions > :global(.ask) {
    grid-column: 1 / -1;
    white-space: normal;
  }
  .ractions > :global(.ask + .btn) {
    grid-column: 2;
  }
  .slot {
    width: 92px;
  }
  .slot > :global(.btn) {
    width: 100%;
  }
  @container ractions (max-width: 372px) {
    .ractions :global(.btn) {
      padding-inline: 10px;
    }
    .slot {
      width: 80px;
    }
  }
  @container ractions (max-width: 344px) {
    .ractions :global(.btn) {
      padding-inline: 6px;
      font-size: 11.5px;
    }
    .slot {
      width: 64px;
    }
  }
  @container ractions (max-width: 298px) {
    .ractions :global(.giveback-what) {
      display: none;
    }
  }
  .failform {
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
  .failplace {
    margin: 0;
    font-size: 12.5px;
  }
  .failplace b {
    font-weight: 600;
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
  .edityourself {
    margin-right: auto;
  }
  .stafflabel {
    flex: 1 1 14em;
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .failform-anchor .staffin {
    flex: 1;
    min-width: 0;
  }
</style>
