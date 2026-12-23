<!--
  The selected measure's properties in the side panel: its breaks, barlines,
  repeats and signs as toggles in columns, its ending as a choice; read-only, the ones that apply as one
  line. `breaks` and `marks` show the breaks and the barlines, repeats, ending
  and signs. Of the barlines at the measure's end one can be on.
-->
<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import { MEASURE_SIGNS } from "$lib/mei-facsimile.ts";
  import {
    BARLINE_NAME,
    endBarlineOf,
    markNames,
    pbAt,
    sbActive,
    SIGN_NAME,
    SIGN_TITLE,
  } from "$lib/zones/measures.ts";
  import type { ZonePages } from "$lib/zones/zone-pages.svelte.ts";

  let {
    model,
    p,
    z,
    canEdit,
    breaks = true,
    marks = true,
  }: {
    model: ZonePages;
    /** The measure's page. */
    p: number;
    /** The measure's index on its page. */
    z: number;
    canEdit: boolean;
    /** The group "Breaks": system start, movement start, pickup. */
    breaks?: boolean;
    /** The groups "Barlines and repeats" and "Signs". */
    marks?: boolean;
  } = $props();

  const pages = $derived(model.pages);
  // The barlines a measure's end can carry.
  const END_BARLINES = [
    {
      bar: "rptend",
      icon: "repeat-end",
      name: "Repeat end",
      title: "A repeat barline at the end of this measure",
    },
    {
      bar: "rptboth",
      icon: "repeat-both",
      name: "Double repeat",
      title:
        "A double repeat barline at the end of this measure: the end of one repeat and the start of the next",
    },
    {
      bar: "dbl",
      icon: "barline-double",
      name: BARLINE_NAME.dbl,
      title:
        "Two thin lines at the end of this measure. Before a change of key or time signature, set it on the measure before the change.",
    },
    {
      bar: "end",
      icon: "barline-final",
      name: BARLINE_NAME.end,
      title:
        "A thin and a thick line at the end of this measure, as at the end of a movement",
    },
  ] as const;
</script>

{#if canEdit}
  <div class="selprops">
    {#if breaks}
      <p class="selgroup">Breaks</p>
      <div class="selflags selgrid" role="group" aria-label="Breaks">
        <button
          type="button"
          class="chip-switch"
          class:on={sbActive(pages, p, z)}
          aria-pressed={sbActive(pages, p, z)}
          onclick={() => model.toggleSb(p, z)}
          disabled={pbAt(z)}
          title={pbAt(z)
            ? "The first measure on a page always starts a system"
            : "This measure starts a new system (line) of the score"}
          ><span class="sellong">Starts a system</span><span class="selshort"
            >System</span
          ></button
        >
        <button
          type="button"
          class="chip-switch"
          class:on={pages[p].zones[z].pickup}
          aria-pressed={pages[p].zones[z].pickup}
          onclick={() => model.togglePickup(p, z)}
          title={`An incomplete measure that is not counted: numbered 0 at the start of a movement, otherwise it and the measure before it are numbered as halves, e.g. 12a and 12b`}
          >Pickup</button
        >
      </div>
    {/if}
    {#if marks}
      <p class="selgroup">Barlines and repeats</p>
      <div
        class="selflags selgrid"
        role="group"
        aria-label="Barlines and repeats"
      >
        <button
          type="button"
          class="chip-switch"
          class:on={!!pages[p].zones[z].rptStart}
          aria-pressed={!!pages[p].zones[z].rptStart}
          onclick={() => model.toggleRepeatStart(p, z)}
          aria-label="Repeat start"
          title="A repeat barline at the start of this measure"
          ><Icon name="repeat-start" /><span class="sellong">Repeat start</span
          ></button
        >
        {#each END_BARLINES as { bar, icon, name, title } (bar)}
          {@const on = endBarlineOf(pages[p].zones[z]) === bar}
          <button
            type="button"
            class="chip-switch"
            class:on
            aria-pressed={on}
            onclick={() => model.toggleEndBarline(p, z, bar)}
            aria-label={name}
            {title}
            ><Icon name={icon} /><span class="sellong">{name}</span></button
          >
        {/each}
      </div>
      <p class="selgroup">Ending</p>
      <div class="selflags">
        <div
          class="seg"
          role="group"
          aria-label="Ending"
          title="The ending (volta) this measure belongs to; neighbouring measures with the same ending share one bracket"
        >
          {#each ["", "1", "2", "3"] as n (n)}
            <button
              type="button"
              class:on={(pages[p].zones[z].ending ?? "") === n}
              aria-pressed={(pages[p].zones[z].ending ?? "") === n}
              onclick={() => model.setEnding(p, z, n)}
              >{#if n}{n}.{:else}<span class="sellong">No ending</span><span
                  class="selshort">No</span
                >{/if}</button
            >
          {/each}
        </div>
      </div>
      <p class="selgroup">Signs</p>
      <div class="selflags selgrid three" role="group" aria-label="Signs">
        {#each MEASURE_SIGNS as sign (sign)}
          <button
            type="button"
            class="chip-switch"
            class:on={!!pages[p].zones[z].signs?.includes(sign)}
            aria-pressed={!!pages[p].zones[z].signs?.includes(sign)}
            onclick={() => model.toggleSign(p, z, sign)}
            aria-label={SIGN_NAME[sign]}
            title={SIGN_TITLE[sign]}
            >{#if sign === "segno" || sign === "coda"}<Icon name={sign} /><span
                class="sellong">{SIGN_NAME[sign]}</span
              >{:else}{SIGN_NAME[sign]}{/if}</button
          >
        {/each}
      </div>
    {/if}
  </div>
{:else}
  <!-- Read-only, the toggles give way to the breaks that apply. -->
  {@const flags = [
    breaks && sbActive(pages, p, z) ? "Starts a system" : "",
    breaks && pages[p].zones[z].pickup ? "Pickup" : "",
    ...(marks ? markNames(pages[p].zones[z]) : []),
  ].filter(Boolean)}
  {#if flags.length}
    <p class="selflagtext">{flags.join(" · ")}</p>
  {/if}
{/if}
