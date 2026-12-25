<!--
  The campaign onboarding wizard. One flow across several screens, driven by
  the step index in the wizard store rather than by the URL, so state survives
  moving between steps. Arriving with ?slug=<name> (from the landing's start
  card) prefills the name. The name "new" is reserved in the slug registry, so
  no campaign can shadow this route.
-->
<script lang="ts">
  import { untrack } from "svelte";
  import { replaceState } from "$app/navigation";
  import { page } from "$app/state";
  import { auth, login } from "$lib/auth.svelte.ts";
  import {
    currentSetup,
    draftSnapshot,
    extendHold,
    saveDraft,
    startNewSetup,
    wizard,
  } from "$lib/wizard.svelte.ts";
  import CampaignNameStep from "$lib/components/CampaignNameStep.svelte";
  import CampaignLicenseStep from "$lib/components/CampaignLicenseStep.svelte";
  import CampaignTasksStep from "$lib/components/CampaignTasksStep.svelte";
  import CampaignUploadStep from "$lib/components/CampaignUploadStep.svelte";
  import CampaignPagesStep from "$lib/components/CampaignPagesStep.svelte";
  import CampaignSourceStep from "$lib/components/CampaignSourceStep.svelte";
  import CampaignPiecesStep from "$lib/components/CampaignPiecesStep.svelte";
  import CampaignPreparationStep from "$lib/components/CampaignPreparationStep.svelte";
  import WizardCard from "$lib/components/WizardCard.svelte";

  // A name chosen on another page starts a setup of its own.
  const chosen = page.url.searchParams.get("slug")?.toLowerCase();
  if (chosen && chosen !== wizard.handle.trim())
    startNewSetup(auth.user?.login ?? "", chosen);
  // The parameter stays until there is a login, which returns to this address,
  // and is dropped then, so that a return to it does not start another setup.
  $effect(() => {
    if (!auth.user || !page.url.searchParams.has("slug")) return;
    const url = new URL(page.url);
    url.searchParams.delete("slug");
    replaceState(url, page.state);
  });

  // Mirror the wizard's entries into the browser as they change, so a setup
  // interrupted here can be continued from the landing's draft list. The draft
  // is collected on every change but written on a debounce, since one write
  // serialises all of it; a page about to go away — a Back press, a closed tab,
  // a link to another page of the app — writes what is pending first, so the
  // last edits before it are kept.
  let pending: (() => void) | null = null;
  $effect(() => {
    const owner = auth.user?.login;
    const snapshot = draftSnapshot();
    if (!owner) return;
    const flush = () => {
      pending = null;
      saveDraft(owner, snapshot);
    };
    pending = flush;
    const timer = setTimeout(flush, 500);
    addEventListener("pagehide", flush);
    return () => {
      clearTimeout(timer);
      removeEventListener("pagehide", flush);
    };
  });
  $effect(() => () => pending?.());

  // The reserved name is held for a day; each step opened extends that when
  // needed.
  $effect(() => {
    void wizard.step;
    void currentSetup();
    const owner = auth.user?.login;
    if (owner) untrack(() => void extendHold(owner, wizard));
  });
</script>

<svelte:head>
  <title>New campaign · Let's Encode!</title>
</svelte:head>

<!--
  Every step renders the full workbench shell itself; this route only decides
  which step is on screen.
-->
{#if auth.status === "loading"}
  <p class="note checking">Checking your session…</p>
{:else if !auth.user}
  <WizardCard step="name" heading="Start a new encoding campaign">
    <p class="note login-note">
      {#if auth.expired}Your GitHub login has expired.{/if}
      Log in with GitHub to create a campaign. Its score, configuration and progress
      live in a repository on your account.
    </p>
    {#snippet footer()}
      <button
        type="button"
        class="btn btn-primary press-touch"
        onclick={() => login()}
      >
        Log in with GitHub
      </button>
    {/snippet}
  </WizardCard>
{:else if wizard.step === "name"}
  <CampaignNameStep />
{:else if wizard.step === "license"}
  <CampaignLicenseStep />
{:else if wizard.step === "tasks"}
  <CampaignTasksStep />
{:else if wizard.step === "upload"}
  <CampaignUploadStep />
{:else if wizard.step === "pages"}
  <CampaignPagesStep />
{:else if wizard.step === "source"}
  <CampaignSourceStep />
{:else if wizard.step === "pieces"}
  <CampaignPiecesStep />
{:else}
  <!-- The step keeps the measured pages, the error and the progress of its
       setup, so another setup gets a step of its own. -->
  {#key currentSetup()}
    <CampaignPreparationStep />
  {/key}
{/if}

<style>
  .checking {
    padding: 2rem 1.5rem;
  }
  .login-note {
    margin-top: 16px;
    font-size: 13.5px;
  }
</style>
