<!--
  Setups started in this browser and not finished. The wizard mirrors its entries
  into the browser's storage as they are entered, so one can be picked up here.

  Resuming loads the entries back into the wizard and opens it at /new, on the
  step the setup was left on.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { onDestroy } from "svelte";
  import { auth } from "$lib/auth.svelte.ts";
  import DiscardSetupConfirm from "$lib/components/DiscardSetupConfirm.svelte";
  import ListPanel from "$lib/components/campaign-list/ListPanel.svelte";
  import Notice, { splitMessage } from "$lib/components/Notice.svelte";
  import {
    createdElsewhere,
    creationOf,
  } from "$lib/campaign-creations.svelte.ts";
  import {
    readDraft,
    resumableDrafts,
    type WizardDraft,
  } from "$lib/wizard-draft.ts";
  import {
    WIZARD_STEPS,
    discardSetup,
    discardedRelease,
    draftStatus,
    extendHold,
    leaveForDraft,
    leaving,
    registeredNote,
    resetWizard,
    resumeDraft,
    stepIndex,
    wizard,
  } from "$lib/wizard.svelte.ts";

  let drafts = $state<WizardDraft[]>([]);
  // These notes are shown on this visit only.
  onDestroy(() => {
    discardedRelease.note = null;
    createdElsewhere.length = 0;
  });
  const isRunning = (draft: WizardDraft) => creationOf(draft.id)?.busy === true;
  let busy = $state<string | null>(null);
  let confirming = $state<string | null>(null);
  let error = $state<string | null>(null);

  $effect(() => {
    const owner = auth.user?.login;
    const stored = owner ? resumableDrafts(owner) : [];
    // Read again when the creation of one of them stops or ends.
    stored.forEach(isRunning);
    drafts = stored;
  });

  // The name of a setup with a repository can no longer be changed, so its
  // hold is extended here too.
  $effect(() => {
    const owner = auth.user?.login;
    if (!owner) return;
    for (const draft of resumableDrafts(owner))
      if (draft.repo) void extendHold(owner, draft);
  });

  /** "Step x of y" for the step a draft was left on. */
  const stepLine = (draft: WizardDraft): string =>
    `Step ${stepIndex(draft.entries.step) + 1} of ${WIZARD_STEPS.length}`;

  /** Resume a setup; where the one open in the wizard would lose something,
      the wizard opens on that one and asks first. */
  async function continueSetup(draft: WizardDraft) {
    if (busy) return;
    error = null;
    confirming = null;
    leaveForDraft(draft.owner, draft.handle, () => void open(draft));
    if (leaving.ask) await goto("/new");
  }

  async function open(draft: WizardDraft) {
    busy = draft.handle;
    try {
      await resumeDraft(draft.owner, draft.handle);
      await goto("/new");
    } catch (err) {
      // A row whose record is gone — finished or discarded in another tab —
      // has nothing left to continue.
      if (!readDraft(draft.owner, draft.handle))
        drafts = drafts.filter((d) => d.handle !== draft.handle);
      console.error("Continuing a setup failed:", (err as Error).message);
      const text = `Could not resume “${draft.handle}”: ${(err as Error).message}`;
      if (page.route.id === "/new") draftStatus.resumeNotice = text;
      else error = text;
    }
    busy = null;
  }

  async function discard(draft: WizardDraft) {
    confirming = null;
    busy = draft.handle;
    if ((await discardSetup(draft.owner, draft)) && wizard.id === draft.id)
      resetWizard();
    drafts = resumableDrafts(draft.owner);
    busy = null;
  }
</script>

{#if drafts.length || discardedRelease.note || createdElsewhere.length}
  <ListPanel>
    <h2 class="sectitle">Drafts</h2>
    <div class="items">
      {#each drafts as draft (draft.handle)}
        {@const title = draft.entries.title.trim() || draft.handle}
        {@const running = isRunning(draft)}
        <div class="item">
          <span class="itext">
            <span class="ititle" {title}>{title}</span>
            <span class="isub" title={draft.handle}
              >{running ? "Being created…" : stepLine(draft)} · {draft.handle}</span
            >
          </span>
          {#if confirming === draft.handle}
            <span class="ask">
              <DiscardSetupConfirm
                repo={draft.repo}
                onconfirm={() => discard(draft)}
                oncancel={() => (confirming = null)}
                disabled={busy !== null}
              />
            </span>
          {:else}
            <span class="actions">
              <button
                type="button"
                class="btn btn-icon btn-small btn-danger press-touch"
                onclick={() => (confirming = draft.handle)}
                disabled={busy !== null || running || draft.claim?.registered}
                aria-label="Discard the setup of {title}"
                title={draft.claim?.registered
                  ? registeredNote(draft.claim.name)
                  : running
                    ? "The campaign is being created. The setup can be discarded if that fails."
                    : "Discard this setup"}><Icon name="trash" /></button
              >
              <button
                type="button"
                class="btn btn-small"
                onclick={() => continueSetup(draft)}
                disabled={busy !== null}
                aria-label="{running
                  ? 'Show the progress'
                  : 'Resume the setup'} of {title}"
              >
                {busy === draft.handle
                  ? "Working…"
                  : running
                    ? "Show progress"
                    : "Resume"}
              </button>
            </span>
          {/if}
        </div>
      {/each}
    </div>
    {#each createdElsewhere as { name, title } (name)}
      <Notice
        tone="ok"
        title={`“${title}” was created`}
        action={{ label: "Open", href: `/${name}` }}
      />
    {/each}
    {#if error}
      <Notice tone="err" {...splitMessage(error)} />
    {/if}
    {#if discardedRelease.note}
      <p class="msg-warn" role="status">{discardedRelease.note}</p>
    {/if}
  </ListPanel>
{/if}

<style>
  .actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  /* The question, with the repository note, takes the row's full width, below
     the setup it is about. */
  .ask {
    grid-column: 1 / -1;
  }
</style>
