<!--
  The report on the uploaded encodings that are accepted: per file its size,
  what the organiser may have to check, and what else the platform does with
  it (encoding-report.ts). A note opens to the places it is about; what it
  means is its tooltip. A single file is open, several are closed to one row
  each.
-->
<script lang="ts">
  import Icon from "./Icon.svelte";
  import Notice from "./Notice.svelte";
  import {
    licenceName,
    licenceNote,
    type EncodingReport,
    type ReportNote,
  } from "$lib/encoding-report.ts";

  let {
    encodings,
    license,
  }: {
    encodings: { name: string; report: EncodingReport }[];
    /** The campaign's licence, an id of LICENSES. */
    license: string;
  } = $props();

  const files = $derived(
    encodings.map(({ name, report }) => {
      const licence = licenceNote(report.licence, license);
      return {
        name,
        size: [...report.counts, licenceName(report.licence)].join(" · "),
        check: licence ? [licence, ...report.check] : report.check,
        info: report.info,
      };
    }),
  );
  const single = $derived(files.length === 1);
</script>

{#snippet notes(heading: string, list: ReportNote[])}
  {#if list.length}
    <div class="notes">
      <span class="group">{heading}</span>
      {#each list as { text, help, list: places } (text)}
        <details>
          <summary title={help}>
            <Icon name="chevron-right" size={14} /><span>{text}</span>
          </summary>
          <ul>
            {#each places as place, i (i)}<li>{place}</li>{/each}
          </ul>
        </details>
      {/each}
    </div>
  {/if}
{/snippet}

<Notice
  tone="ok"
  live={false}
  title={single
    ? "The encoding is accepted"
    : `${files.length} encodings are accepted`}
  detail={files.some((file) => file.check.length)
    ? "These points are not errors. Continue, or correct a file and add it again."
    : undefined}
>
  {#each files as { name, size, check, info }, i (i)}
    <details class="file" open={single}>
      <summary>
        <Icon name="chevron-right" size={14} />
        <span class="head">
          <span class="name">{name}</span>
          <span
            title="The platform replaces the file's page and system breaks with those of the pages."
            >{size}</span
          >
        </span>
        {#if check.length && !single}<span class="count"
            >{check.length} to check</span
          >{/if}
      </summary>
      {@render notes("To check", check)}
      {@render notes("For information", info)}
      {#if !check.length && !info.length}
        <p class="notes">Nothing to check.</p>
      {/if}
    </details>
  {/each}
</Notice>

<style>
  .file {
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--nt-line);
  }
  summary {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    cursor: pointer;
    list-style: none;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  summary > :global(svg) {
    flex: none;
    margin-top: 2px;
    color: var(--ink-faint);
    transition: transform var(--dur-short) var(--ease);
  }
  details[open] > summary > :global(svg) {
    transform: rotate(90deg);
  }
  .head {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .name {
    font-weight: 600;
    color: var(--ink);
  }
  .count {
    flex: none;
    font-weight: 600;
  }
  .notes {
    margin: 10px 0 0 20px;
  }
  .group {
    font-weight: 600;
    color: var(--ink);
  }
  .notes summary {
    padding: 4px 0;
    color: var(--ink);
  }
  /* A note can name a place in every measure of the file. */
  ul {
    max-height: 168px;
    overflow: auto;
    margin: 0 0 6px 20px;
    padding: 0;
    list-style: none;
  }
  @media (pointer: coarse) {
    .notes summary {
      padding: 8px 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    summary > :global(svg) {
      transition: none;
    }
  }
</style>
