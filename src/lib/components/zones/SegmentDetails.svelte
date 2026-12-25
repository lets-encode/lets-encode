<!--
  The selected measure in the segmentation's Selection tab: whether a movement
  and whether a section starts at it, as two switches of their own, each with
  the name's field while it is on; read-only, what starts as one line and the
  segment as another. The movement of the first measure and the first section of
  a movement in which another one follows are on and locked. Docked as a sheet,
  the field stands beside its switch and the segment the measure lies in below
  them as one line.
-->
<script lang="ts">
  import { tick } from "svelte";
  import Icon from "$lib/components/Icon.svelte";
  import type { Division } from "$lib/mei-facsimile.ts";
  import type { Corrector } from "$lib/zones/corrector.svelte.ts";
  import {
    sectionImplied,
    sectionLocked,
    startsMovement,
    startsSection,
  } from "$lib/zones/measures.ts";
  import { divisionLabel, pageRange } from "$lib/zones/segments.ts";

  let {
    corrector: c,
    p,
    z,
  }: {
    corrector: Corrector;
    /** The measure's page. */
    p: number;
    /** The measure's index on its page. */
    z: number;
  } = $props();

  const { ed, model, canEdit } = $derived(c);
  const pages = $derived(model.pages);
  const outline = $derived(model.outline);
  const segment = $derived(outline.segments[outline.segmentOf[p][z]]);
  const zone = $derived(pages[p].zones[z]);

  const starts = $derived([
    {
      level: "mdiv" as Division,
      text: "New movement",
      name: "Movement name",
      placeholder: "Name, e.g. Menuetto",
      on: startsMovement(pages, p, z),
      value: zone.mdivName ?? "",
      locked: sectionLocked(pages, p, z)
        ? "The first measure always starts the first movement"
        : null,
      title:
        "A new movement or a new variation, or a place where the braces, the grouping or the instruments are set anew. A system that only leaves out staves that rest is not one.",
    },
    {
      level: "section" as Division,
      text: "New section",
      name: "Section name",
      placeholder: "Name, e.g. Trio",
      on: startsSection(pages, p, z),
      value: zone.sectionName ?? "",
      locked: sectionImplied(pages, p, z)
        ? "The movement has another section, so its first one starts here"
        : null,
      title:
        "A named part within a movement, such as a minuet, a trio, an introduction, a waltz, a coda or a new tempo. Also a theme, an exposition, or another part you find useful.",
    },
  ]);
  const segmentLine = $derived(
    `${segment.label} · ${segment.measures} measure${segment.measures === 1 ? "" : "s"} · ${pageRange(segment.pages)}`,
  );

  let fields = $state<HTMLDivElement>();
  // With a mouse or the keys the name can be typed at once; on a touch screen
  // the field would open the keyboard over the page.
  async function toggle(level: Division, on: boolean) {
    model.setStart(p, z, level, on);
    if (!on || c.coarse) return;
    await tick();
    fields?.querySelector<HTMLInputElement>(`#segname-${level}`)?.focus();
  }
</script>

{#if canEdit}
  <div class="starts" class:docked={c.view.docked} bind:this={fields}>
    {#each starts as s (s.level)}
      <div class="selflags">
        <button
          type="button"
          class="chip-switch"
          class:on={s.on}
          class:locked={s.locked}
          aria-pressed={s.on}
          aria-disabled={s.locked ? "true" : undefined}
          title={s.locked ?? s.title}
          onclick={() => {
            if (!s.locked) void toggle(s.level, !s.on);
          }}
          >{s.text}{#if s.locked}<Icon name="lock" size={12} />{/if}</button
        >
        <!-- Each keystroke sets the name; leaving the field records the step. -->
        {#if s.on}
          <input
            id={`segname-${s.level}`}
            class="ctl"
            aria-label={s.name}
            placeholder={s.placeholder}
            value={s.value}
            oninput={(e) => model.setName(p, z, s.level, e.currentTarget.value)}
            onchange={(e) => {
              model.setName(p, z, s.level, e.currentTarget.value.trim());
              ed.commit();
            }}
          />
        {/if}
      </div>
    {/each}
    {#if c.view.docked}
      <p class="selflagtext">{segmentLine}</p>
    {/if}
  </div>
{:else}
  <!-- Read-only: what the measure starts and the segment it lies in. -->
  {@const start = divisionLabel(outline, p, z)}
  {#if start}
    <p class="selflagtext">{start.title}</p>
  {/if}
  <p class="selflagtext">{segmentLine}</p>
{/if}

<style>
  .starts {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .locked {
    cursor: default;
  }
  /* The field below its switch, in a sheet beside it. */
  .starts input {
    flex: 1 1 100%;
    min-width: 0;
  }
  .docked {
    gap: 8px;
  }
  .starts.docked input {
    flex: 1 1 0;
  }
</style>
