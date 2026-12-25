<!--
  The campaign's details in the side panel, above the campaign comments: its
  description, licence and number of reviews for everyone, and for the owner
  also its repository, the score's header fields and who worked on it.
-->
<script lang="ts">
  import { readForge } from "$lib/command-runner.svelte.ts";
  import { handle } from "$lib/campaign-graph.ts";
  import { LICENSES } from "$lib/licenses.ts";
  import type { HistoryRow } from "$lib/campaign-tables.ts";
  import type { ScoreHead } from "$lib/campaign-page/score-head.svelte.ts";

  let {
    full,
    scoreHead,
    history,
    logins,
    owner,
    repo,
    description,
    license,
    passThreshold,
  }: {
    /** Show the owner's details too. */
    full: boolean;
    /** The score's header; null in a campaign of several pieces. */
    scoreHead: ScoreHead | null;
    history: HistoryRow[];
    logins: Record<string, string>;
    owner: string;
    repo: string;
    description: string;
    license: string;
    passThreshold: number;
  } = $props();

  // Everyone the campaign history records as having acted on the score.
  const workedOn = $derived(
    [...new Set(history.map((h) => h.user_id))].filter(Boolean),
  );
  const licence = $derived(LICENSES.find((l) => l.id === license));
</script>

<div class="cinfo">
  {#if description}
    <p class="about">{description}</p>
  {/if}
  <div class="isec">
    <div
      class="irow"
      title={`Contributions to this campaign are published under this licence.${licence ? ` ${licence.info}` : ""}`}
    >
      <span>Licence</span>
      {#if licence}
        <a href={licence.url} target="_blank" rel="noreferrer"
          >{licence.name.split(" — ")[0]}</a
        >
      {:else}
        <span>{license || "—"}</span>
      {/if}
    </div>
    <div
      class="irow"
      title={passThreshold > 0
        ? "Each task is done once this many reviews approve it."
        : "A task is done as soon as its submission is accepted."}
    >
      <span>Reviews per task</span>
      <span>{passThreshold}</span>
    </div>
    {#if full}
      <div class="irow">
        <span>Repository</span>
        <a
          class="mono"
          href={readForge().repoWebUrl(owner, repo)}
          target="_blank"
          rel="noreferrer">{owner}/{repo}</a
        >
      </div>
    {/if}
  </div>
  {#if full}
    <div class="isec">
      {#if scoreHead}<span class="seclabel">Score</span>{/if}
      {#if scoreHead?.state === "loading"}
        <span class="muted inote">Loading the score header…</span>
      {:else if scoreHead?.state === "error"}
        <span class="muted inote">Could not read the score.</span>
      {:else if scoreHead?.state === "done" && !scoreHead.head}
        <span class="muted inote">The score has no MEI header.</span>
      {:else if scoreHead?.head}
        <div class="irow">
          <span>Title</span>
          <span>{scoreHead.head.title || "—"}</span>
        </div>
        <div class="irow">
          <span>Composer</span>
          <span>{scoreHead.head.composer || "—"}</span>
        </div>
      {/if}
      <div
        class="irow"
        title="Everyone in the campaign's log: claims, submissions, reviews and comments."
      >
        <span>Took part</span>
        <span>
          {#if workedOn.length}
            {#each workedOn as u, i (u)}{i > 0 ? ", " : ""}<a
                class="mono"
                href={readForge().userWebUrl(handle(logins, u))}
                target="_blank"
                rel="noreferrer">@{handle(logins, u)}</a
              >{/each}
          {:else}—{/if}
        </span>
      </div>
    </div>
  {/if}
</div>

<style>
  .cinfo {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 2px 2px 12px;
    border-bottom: 1px solid var(--line);
  }
  .about {
    margin: 0;
    font-size: 13px;
    line-height: 1.5;
    color: var(--ink);
    overflow-wrap: anywhere;
    white-space: pre-line;
  }
  .isec {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .inote {
    font-size: 11px;
  }
  /* A fixed label column with the value directly after it, left-aligned. */
  .irow {
    display: grid;
    grid-template-columns: 120px minmax(0, 1fr);
    gap: 10px;
    font-size: 12px;
  }
  /* On the recessed panel, labels take the soft ink (faint ink is for the
     canvas and cards). */
  .irow > span:first-child {
    color: var(--ink-soft);
  }
  .irow > :last-child {
    overflow-wrap: anywhere;
  }
  .irow a {
    color: var(--link);
    text-decoration: none;
  }
  @media (hover: hover) {
    .irow a:hover {
      text-decoration: underline;
    }
  }
  .seclabel {
    font-weight: 600;
    font-size: 12px;
    color: var(--ink-soft);
  }
</style>
