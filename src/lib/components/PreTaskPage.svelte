<!--
  The page of a pre-task editor (the zone editor, the alignment, the score
  definition): the work area and its side panel in the shell .workshell, or the
  page's state while the task is not loaded, and the overlay of its commands.
  The children are given the loaded task.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { page } from "$app/state";
  import { auth } from "$lib/auth.svelte.ts";
  import { recordCampaignTitle } from "$lib/campaign-title.svelte.ts";
  import type { FacsimileTaskData } from "$lib/setup-commands.ts";
  import type { PreTaskSession } from "$lib/pre-task-session.svelte.ts";
  import LoadingOverlay from "./LoadingOverlay.svelte";
  import PageState from "./PageState.svelte";

  let {
    session,
    campaign,
    loading,
    class: className = "",
    children,
  }: {
    session: PreTaskSession;
    /** The campaign's name in the URL. */
    campaign: string;
    /** What is loading, as in "the score". */
    loading: string;
    class?: string;
    children: Snippet<[FacsimileTaskData]>;
  } = $props();

  const place = $derived(session.campaign);
  const coarse = new MediaQuery("(pointer: coarse)", false);
  $effect(() => {
    if (session.tables) recordCampaignTitle(campaign, session.tables.title);
  });
</script>

<LoadingOverlay runner={session.runner} />

<!-- On touch screens a long press opens no context menu (Android's save
     image menu) outside text fields and comment text. -->
<div
  class="workshell corrector sidehost {className}"
  data-stage={session.mode?.stage ?? "pre"}
  role="presentation"
  oncontextmenu={(e) => {
    if (
      coarse.current &&
      !(e.target as Element).closest(
        "input, textarea, [contenteditable], .cbody",
      )
    )
      e.preventDefault();
  }}
>
  {#if place.error}
    <PageState error={place.error} onretry={() => place.retry()} />
  {:else if place.notFound}
    <PageState missingCampaign={campaign} />
  {:else if auth.status === "loading" || !place.resolved}
    <PageState loading="the campaign" />
  {:else if !auth.user}
    <PageState loggedOut />
  {:else if session.loading}
    <PageState {loading} />
  {:else if session.missing}
    <PageState missingTask={page.params.task} {campaign} />
  {:else if session.loadError}
    <PageState error={session.loadError} onretry={() => session.load()} />
  {:else if session.data}
    {@render children(session.data)}
  {/if}
</div>
