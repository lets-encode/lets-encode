<!--
  Wizard step 1: the campaign's name, title and description. The name is the repo
  name and the registry slug at once, so it is checked for availability as it is
  typed and held in the registry on Continue — from then on it is the campaign's
  name rather than a proposal, and the field is locked. Holding it here is what
  keeps a slow setup from losing the name it was promised: nothing later has to
  ask for it again.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import { page } from "$app/state";
  import { replaceState } from "$app/navigation";
  import { auth } from "$lib/auth.svelte.ts";
  import { provider } from "$lib/forge/config.ts";
  import { searchReposByTopic, repoExists } from "$lib/forge/github-rest.ts";
  import {
    claimName,
    lookupSlug,
    newClaimToken,
    releaseClaim,
    releaseFailedNote,
  } from "$lib/campaign-resolve.ts";
  import { readDraft } from "$lib/wizard-draft.ts";
  import { isValidHandle } from "$lib/campaign-handle.ts";
  import {
    wizard,
    currentSetup,
    draftSnapshot,
    nextStep,
    saveDraft,
    MAX_DESCRIPTION_LENGTH,
  } from "$lib/wizard.svelte.ts";
  import type { RepoSummary } from "$lib/forge/types.ts";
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

  // Arriving with a chosen name (/new?slug=, from the landing's start card):
  // prefill the name field unless a name is held already, and drop the
  // parameter, so a return to this step does not apply it again. Names are
  // lowercase, so the field lowercases what is entered. /new?division=page
  // divides this setup's encoding by page, for testing.
  $effect(() => {
    const chosen = page.url.searchParams.get("slug");
    const division = page.url.searchParams.get("division");
    if (!chosen && division === null) return;
    if (chosen && !wizard.claim) wizard.handle = chosen.toLowerCase();
    if (division !== null)
      wizard.divisionOverride = division === "page" ? "page" : null;
    const url = new URL(page.url);
    url.searchParams.delete("slug");
    url.searchParams.delete("division");
    replaceState(url, page.state);
  });

  // A name the registry may hold for this browser without the setup holding it:
  // the answer to its claim never arrived, or giving it back failed. Claiming
  // it again under the same token succeeds.
  let unsettled = $state.raw<{ name: string; token: string } | null>(null);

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
    /** Reserved by this browser's own unfinished setup of the same name. */
    | { state: "draft"; resumable: boolean }
    | { state: "unknown" }
  >({ state: "idle" });
  let handleCheckSeq = 0;

  $effect(() => {
    const h = wizard.handle.trim();
    const user = auth.user;
    const token = auth.token ?? undefined;
    const repos = campaignRepos;
    const ownClaim = unsettled?.name === h;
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
          !(slug.status === "pending" && ownClaim)
        ) {
          // A pending hold may be this browser's own: an unfinished setup of
          // the same name keeps its claim token in its draft record.
          const draft =
            slug.status === "pending"
              ? readDraft(auth.user?.login ?? "", h)
              : null;
          if (draft?.owner === user.login && draft.claim?.name === h) {
            handleCheck = { state: "draft", resumable: draft.repo !== null };
          } else {
            handleCheck = { state: "taken", by: "an existing campaign" };
          }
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

  // Why Continue is disabled, beside it in the footer.
  const blockReason = $derived.by(() => {
    const h = wizard.handle.trim();
    const t = wizard.title.trim();
    if (!h && !t) return "Enter a campaign name and a title.";
    if (!h) return "Enter a campaign name.";
    if (!isValidHandle(h)) return "The campaign name is not valid yet.";
    if (handleCheck.state === "checking") return "Checking the name…";
    if (
      handleCheck.state === "taken" ||
      handleCheck.state === "reserved" ||
      handleCheck.state === "draft"
    )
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
    const token = unsettled?.name === name ? unsettled.token : newClaimToken();
    const result = await claimName(name, token);
    claiming = false;
    unsettled =
      "error" in result && result.error === "unreachable"
        ? { name, token }
        : null;
    // A name reserved after another setup was opened belongs to none: it is
    // given back.
    if (setup !== currentSetup()) {
      if ("token" in result) void releaseClaim(name, result.token);
      return;
    }
    if ("token" in result) {
      wizard.claim = { name, token: result.token, expiresAt: result.expiresAt };
      // Stored at once, so the reservation is kept with the setup.
      saveDraft(auth.user?.login ?? "", draftSnapshot());
      nextStep();
      return;
    }
    claimError =
      result.error === "taken"
        ? `“${name}” has just been taken by another campaign. Choose a different name.`
        : result.error === "invalid"
          ? `“${name}” cannot be used as a campaign name.`
          : result.error === "limit"
            ? "You are holding the names of too many unfinished setups. Discard one under Drafts on the campaign list, or wait until a name is released 24 hours after it was reserved."
            : "detail" in result && result.detail
              ? `The name could not be reserved: ${result.detail}. Try again.`
              : "The name could not be reserved just now. Check your connection and try again.";
  }

  // Take over the name held by this browser's unfinished setup of the same
  // name. Its record is keyed by the name, so this setup's next save replaces
  // it. Only while that setup has no repository — once one exists, the name
  // belongs to it and the setup must be continued instead.
  function adoptClaim() {
    const h = wizard.handle.trim();
    const draft = readDraft(auth.user?.login ?? "", h);
    if (
      draft?.owner !== auth.user?.login ||
      draft?.claim?.name !== h ||
      draft?.repo
    )
      return;
    wizard.claim = draft.claim;
  }

  async function changeName() {
    const claim = wizard.claim;
    if (!claim || nameFixed) return;
    // The field unlocks either way: a registry that cannot be reached must not
    // trap the campaign under a name. An unreleased hold runs out on its own.
    wizard.claim = null;
    claimError = null;
    saveDraft(auth.user?.login ?? "", draftSnapshot());
    const released = await releaseClaim(claim.name, claim.token);
    releaseNote = released ? null : releaseFailedNote(claim.name);
    if (!released) unsettled = { name: claim.name, token: claim.token };
  }
</script>

<form onsubmit={submit}>
  <WizardCard
    step="name"
    heading="Name your campaign"
    intro="The name identifies the campaign to volunteers and becomes its address."
    status="choosing the name"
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
      <span class="hint">Used in the URL and as the Git repository name.</span>
      {#if wizard.divisionOverride === "page"}
        <span class="hint">Test: encoding is divided by page.</span>
      {/if}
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
          <Icon name="warning" size={12} /> Reserved by your unfinished setup of this
          campaign
        </span>
        {#if handleCheck.resumable}
          <a class="hint" href="/campaigns">
            Continue that setup from the campaign list
          </a>
        {:else}
          <button
            type="button"
            class="btn btn-small btn-inline"
            onclick={adoptClaim}
          >
            Use the name here — replaces that setup
          </button>
        {/if}
      {:else if handleCheck.state === "reserved"}
        <span class="hint hint-err"
          ><Icon name="warning" size={12} /> This name is reserved and cannot be used
          for a campaign</span
        >
      {:else if handleCheck.state === "invalid"}
        <span class="hint hint-err">
          3–40 characters: lowercase letters, digits, and single internal
          hyphens.
        </span>
      {:else if handleCheck.state === "unknown"}
        <span class="hint">
          Couldn't check availability — it will be verified when the name is
          reserved.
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
        The campaign's readable label, shown wherever it is listed.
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

    <!-- Continue submits the form, so this step draws its own footer. -->
    {#snippet footer()}
      {#if !canAdvance && blockReason}
        <span class="footnote" id="name-block-reason" title={blockReason}
          >{blockReason}</span
        >
      {/if}
      <button
        type="submit"
        class="btn btn-primary press-touch"
        disabled={!canAdvance || claiming}
        aria-describedby={!canAdvance && blockReason
          ? "name-block-reason"
          : undefined}
      >
        {claiming ? "Reserving the name…" : "Continue"}{#if !claiming}<Icon
            name="arrow-right"
          />{/if}
      </button>
    {/snippet}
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
  /* Sits under the field's hints rather than beside the input. */
  .btn-inline {
    margin-top: 0.4rem;
  }
</style>
