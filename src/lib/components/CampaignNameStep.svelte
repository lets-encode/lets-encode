<!--
  Wizard step 1: the campaign's name, title and description. The name is the
  repo name and the registry slug at once, so it is checked for availability as
  it is typed and held in the registry on Continue — from then on it is the
  campaign's name rather than a proposal, and the field is locked. Holding it
  here is what keeps a slow setup from losing the name it was promised: nothing
  later has to ask for it again.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import { auth } from "$lib/auth.svelte.ts";
  import { provider } from "$lib/forge/config.ts";
  import { searchReposByTopic, repoExists } from "$lib/forge/github-rest.ts";
  import {
    giveNameBack,
    heldToken,
    lookupSlug,
    releaseFailedNote,
    reserveName,
  } from "$lib/campaign-resolve.ts";
  import { creationOf } from "$lib/campaign-creations.svelte.ts";
  import { readDraft } from "$lib/wizard-draft.ts";
  import { isValidHandle } from "$lib/campaign-handle.ts";
  import {
    wizard,
    currentSetup,
    discardSetup,
    discardedRelease,
    draftSnapshot,
    dropName,
    leaveForDraft,
    nextStep,
    otherDraft,
    resumeDraft,
    saveDraft,
    MAX_DESCRIPTION_LENGTH,
  } from "$lib/wizard.svelte.ts";
  import type { RepoSummary } from "$lib/forge/types.ts";
  import ConfirmInline from "./ConfirmInline.svelte";
  import WizardCard from "./WizardCard.svelte";

  // Finished campaigns, to catch a name already used by one of them. Setups still
  // in progress are not among them; the registry's reservations cover those.
  let campaignRepos = $state<RepoSummary[]>([]);

  $effect(() => {
    if (auth.status === "loading") return;
    searchReposByTopic(provider.repoTopic, auth.token ?? undefined)
      .then((r) => (campaignRepos = r.repos))
      .catch(() => (campaignRepos = []));
  });

  // Live availability check: against the campaign repos already fetched (public
  // ones of every user, plus the user's own private matches), and against the
  // user's own account for any other repo of the same name. Debounced; a
  // sequence number discards results of superseded checks.
  let handleCheck = $state<
    | { state: "idle" }
    | { state: "invalid" }
    | { state: "reserved" }
    | { state: "checking" }
    | { state: "available" }
    | { state: "held" }
    | { state: "taken"; by: string }
    /** The name of another unfinished setup in this browser; one whose
        campaign is being created, or has its repository, is only resumed. */
    | { state: "draft"; fixed: boolean }
    | { state: "unknown" }
  >({ state: "idle" });
  let handleCheckSeq = 0;
  // The question before the other setup of this name is discarded is open.
  let confirmingDiscard = $state(false);
  // Raised to check the same name again.
  let recheck = $state(0);

  $effect(() => {
    const h = wizard.handle.trim();
    const user = auth.user;
    const token = auth.token ?? undefined;
    const repos = campaignRepos;
    void recheck;
    // Another setup in the wizard can bear the same name: its own.
    void currentSetup();
    confirmingDiscard = false;
    const seq = ++handleCheckSeq;
    if (!h) {
      handleCheck = { state: "idle" };
      return;
    }
    // Already held for this campaign: the registry would report it occupied, and
    // it is occupied — by us.
    if (wizard.claim?.name === h) {
      handleCheck = { state: "held" };
      return;
    }
    // The format rules are pure, so report them whether or not anyone is signed
    // in; only the availability lookups below need a user.
    if (!isValidHandle(h)) {
      handleCheck = { state: "invalid" };
      return;
    }
    if (!user) {
      handleCheck = { state: "idle" };
      return;
    }
    // Another setup is stored under this name: saving this one under it would
    // replace that one, whether or not its reservation still holds.
    const draft = otherDraft(user.login, h);
    if (draft) {
      handleCheck = {
        state: "draft",
        fixed: draft.repo !== null || !!creationOf(draft.id)?.busy,
      };
      return;
    }
    handleCheck = { state: "checking" };
    const timer = setTimeout(async () => {
      const clash = repos.find((r) => r.name.toLowerCase() === h.toLowerCase());
      if (clash) {
        if (seq === handleCheckSeq)
          handleCheck = { state: "taken", by: clash.full_name };
        return;
      }
      try {
        // The slug registry is authoritative for the name, so check it too: a
        // name can be free on the user's GitHub yet already registered to
        // another repo, which would only surface as a 409 after the repo was
        // created. A registry that can't be reached gives a null slug — treated
        // as "unknown" rather than falsely "available".
        const [slug, exists] = await Promise.all([
          lookupSlug(h).catch(() => null),
          repoExists(user.login, h, token),
        ]);
        if (seq !== handleCheckSeq) return;
        if (slug?.status === "reserved") {
          handleCheck = { state: "reserved" };
        } else if (
          slug &&
          slug.status !== "free" &&
          // The registry may hold the name for this browser without a setup
          // holding it: the answer to its claim never arrived, or giving it
          // back failed. It is claimed again under the token kept for it.
          !(slug.status === "pending" && heldToken(user.login, h))
        ) {
          handleCheck = { state: "taken", by: "an existing campaign" };
        } else if (exists) {
          handleCheck = { state: "taken", by: `${user.login}/${h}` };
        } else if (!slug) {
          handleCheck = { state: "unknown" };
        } else {
          handleCheck = { state: "available" };
        }
      } catch {
        if (seq === handleCheckSeq) handleCheck = { state: "unknown" };
      }
    }, 400);
    return () => clearTimeout(timer);
  });

  // A name that is taken or malformed can't proceed. "unknown" may: the registry
  // was unreachable, and the claim on Continue verifies the name anyway.
  const canAdvance = $derived(
    wizard.title.trim() !== "" &&
      isValidHandle(wizard.handle.trim()) &&
      handleCheck.state !== "taken" &&
      handleCheck.state !== "reserved" &&
      handleCheck.state !== "draft" &&
      handleCheck.state !== "checking",
  );

  // Why Continue is disabled, on the line above it.
  const blockReason = $derived.by(() => {
    if (claiming) return "";
    const h = wizard.handle.trim();
    const t = wizard.title.trim();
    if (!h && !t) return "Enter a campaign name and a title.";
    if (!h) return "Enter a campaign name.";
    if (!isValidHandle(h)) return "The campaign name is not valid yet.";
    if (handleCheck.state === "checking") return "Checking the name…";
    if (handleCheck.state === "draft")
      return "Resume that setup, or choose a different campaign name.";
    if (handleCheck.state === "taken" || handleCheck.state === "reserved")
      return "Choose a different campaign name.";
    if (!t) return "Enter a title.";
    return "";
  });

  let claiming = $state(false);
  let claimError = $state<string | null>(null);
  let releaseNote = $state<string | null>(null);

  // The repository is created under the held name, so once it exists the name is
  // fixed for good; before that it can be given back and another one held.
  const nameFixed = $derived(wizard.repo !== null);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!canAdvance || claiming) return;
    const name = wizard.handle.trim();
    // Returning to this step with the name already held: nothing to do again.
    if (wizard.claim?.name === name) {
      nextStep();
      return;
    }
    claiming = true;
    claimError = null;
    releaseNote = null;
    const setup = currentSetup();
    const owner = auth.user?.login ?? "";
    const result = await reserveName(owner, name);
    claiming = false;
    // A name reserved after another setup was opened belongs to none, unless
    // another tab has stored a setup under it: it is given back.
    const stored = readDraft(owner, name);
    if (setup !== currentSetup()) {
      if ("token" in result && stored?.claim?.token !== result.token)
        void giveNameBack(owner, { name, token: result.token });
      return;
    }
    // Another tab has stored a setup under this name since the check, and the
    // hold is that one's.
    if (otherDraft(owner, name)) {
      recheck++;
      return;
    }
    if ("token" in result) {
      wizard.claim = { name, token: result.token, expiresAt: result.expiresAt };
      // Stored at once, so the reservation is kept with the setup.
      saveDraft(owner, draftSnapshot());
      nextStep();
      return;
    }
    claimError =
      result.error === "taken"
        ? `“${name}” has just been taken by another campaign. Choose a different name.`
        : result.error === "invalid"
          ? `“${name}” cannot be used as a campaign name.`
          : result.error === "limit"
            ? "You have too many unfinished setups. Discard one under Drafts in the list of campaigns, or wait: a name is released 24 hours after it was reserved."
            : "detail" in result && result.detail
              ? `The name could not be reserved: ${result.detail}. Try again.`
              : "The name could not be reserved just now. Check your connection and try again.";
  }

  let resuming = $state(false);
  async function resumeThat() {
    resuming = true;
    claimError = null;
    releaseNote = null;
    try {
      await resumeDraft(auth.user?.login ?? "", wizard.handle.trim());
    } catch (err) {
      claimError = `The setup could not be resumed: ${(err as Error).message}.`;
      recheck++;
    }
    resuming = false;
  }

  // Discard the other setup of this name and give the name back, after
  // asking. A name not given back can still be reserved here, under the same
  // token. A setup whose campaign is being created, or has its repository, is
  // only resumed: its name belongs to it.
  async function discardThat() {
    confirmingDiscard = false;
    const owner = auth.user?.login ?? "";
    const name = wizard.handle.trim();
    const draft = readDraft(owner, name);
    if (draft && !draft.repo) {
      handleCheck = { state: "checking" };
      claimError = (await discardSetup(owner, draft, () => {}))
        ? null
        : discardedRelease.note;
      discardedRelease.note = null;
    }
    recheck++;
  }

  async function changeName() {
    const claim = wizard.claim;
    if (!claim || nameFixed) return;
    claimError = null;
    const owner = auth.user?.login ?? "";
    if (!(await dropName(owner))) {
      claimError =
        "The name cannot be changed: this setup is in use, or was changed, in another tab.";
      return;
    }
    // The field unlocks either way: a registry that cannot be reached must not
    // trap the campaign under a name. An unreleased hold runs out on its own.
    const released = await giveNameBack(owner, claim);
    releaseNote = released ? null : releaseFailedNote(claim.name);
  }
</script>

<form onsubmit={submit}>
  <WizardCard
    step="name"
    heading="Name your campaign"
    intro="The name becomes the campaign's address and the name of its GitHub repository."
    status="choosing the name"
    nextSubmits
    nextDisabled={!canAdvance || claiming}
    nextReason={blockReason || undefined}
    nextLabel={claiming ? "Reserving the name…" : "Continue"}
    nextIcon={claiming ? null : "arrow-right"}
  >
    <label class="field stepfield">
      Campaign name
      <input
        class="input"
        bind:value={
          () => wizard.handle, (v) => (wizard.handle = v.toLowerCase())
        }
        placeholder="symphony-9-choral"
        readonly={wizard.claim !== null || claiming}
        required
      />
      {#if handleCheck.state === "checking"}
        <span class="hint">Checking availability…</span>
      {:else if handleCheck.state === "held"}
        <span class="hint hint-ok"
          ><Icon name="check" size={12} /> Reserved for this campaign</span
        >
      {:else if handleCheck.state === "available"}
        <span class="hint hint-ok"
          ><Icon name="check" size={12} /> Available</span
        >
      {:else if handleCheck.state === "taken"}
        <span class="hint hint-err"
          ><Icon name="warning" size={12} /> Already used by {handleCheck.by}</span
        >
      {:else if handleCheck.state === "draft"}
        <span class="hint hint-err">
          <Icon name="warning" size={12} /> You have an unfinished setup with this
          name
        </span>
        <span class="that">
          {#if confirmingDiscard}
            <ConfirmInline
              question="Discard everything entered in that setup?"
              confirm="Discard for good"
              onconfirm={discardThat}
              oncancel={() => (confirmingDiscard = false)}
            />
          {:else}
            <button
              type="button"
              class="btn btn-small"
              onclick={() =>
                leaveForDraft(
                  auth.user?.login ?? "",
                  wizard.handle.trim(),
                  resumeThat,
                  true,
                )}
              disabled={resuming}
            >
              {resuming ? "Working…" : "Resume that setup"}
            </button>
            {#if !handleCheck.fixed}
              <button
                type="button"
                class="btn btn-small btn-danger"
                onclick={() => (confirmingDiscard = true)}
                disabled={resuming}
              >
                <Icon name="trash" />Discard that setup
              </button>
            {/if}
          {/if}
        </span>
      {:else if handleCheck.state === "reserved"}
        <span class="hint hint-err"
          ><Icon name="warning" size={12} /> This name is reserved and cannot be used
          for a campaign</span
        >
      {:else if handleCheck.state === "unknown"}
        <span class="hint">
          The name could not be checked. It is checked again when you continue.
        </span>
      {:else}
        <span class="hint" class:hint-err={handleCheck.state === "invalid"}>
          3–40 characters: lowercase letters, digits and single hyphens between
          them.
        </span>
      {/if}
      {#if wizard.claim && nameFixed}
        <span class="hint">
          The repository {wizard.repo?.full_name} carries this name, so it can no
          longer be changed.
        </span>
      {:else if wizard.claim}
        <button
          type="button"
          class="btn btn-small btn-inline"
          onclick={changeName}
        >
          Use a different name
        </button>
      {/if}
      {#if claimError}
        <span class="hint hint-err" role="alert">{claimError}</span>
      {/if}
      {#if releaseNote}
        <span class="hint" role="status">{releaseNote}</span>
      {/if}
    </label>

    <label class="field stepfield">
      Title
      <input
        class="input"
        bind:value={wizard.title}
        placeholder="e.g. Symphony No. 9 in D minor, Op. 125"
        required
      />
      <span class="hint">
        Shown in the list of campaigns and on the campaign's page.
      </span>
    </label>

    <label class="field stepfield">
      About this campaign
      <textarea
        class="input"
        bind:value={wizard.description}
        rows="3"
        maxlength={MAX_DESCRIPTION_LENGTH}
        placeholder="e.g. Encoding the 1826 first edition of the Ninth Symphony, movement by movement, to a complete MEI score."
      ></textarea>
      <span class="hint">
        Optional: what this campaign sets out to encode, in a few sentences.
        Volunteers see it when they open the campaign. {wizard.description
          .length}/{MAX_DESCRIPTION_LENGTH} characters.
      </span>
    </label>
  </WizardCard>
</form>

<style>
  form {
    /* The workbench inside lays the screen out; the form only submits it. */
    display: contents;
  }
  .stepfield {
    margin-top: 18px;
  }
  .stepfield:first-child {
    margin-top: 26px;
  }
  @media (max-width: 599px) {
    .stepfield {
      margin-top: 14px;
    }
    .stepfield:first-child {
      margin-top: 18px;
    }
  }
  .that {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 6px;
  }
  /* Sits under the field's hints rather than beside the input. */
  .btn-inline {
    margin-top: 0.4rem;
  }
</style>
