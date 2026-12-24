<!--
  The selected measure in the segmentation's Selection tab: what it starts,
  and the names of the movement and the section it lies in, which are kept on
  their first measures, the section's first where the measure starts one; read-only, these as lines. Docked as a sheet, the
  segment it lies in as one line.
-->
<script lang="ts">
  import type { Division } from "$lib/mei-facsimile.ts";
  import { divisionAt, sectionLocked } from "$lib/zones/measures.ts";
  import { divisionLabel, pageRange } from "$lib/zones/segments.ts";
  import type { ZonePages } from "$lib/zones/zone-pages.svelte.ts";

  let {
    model,
    p,
    z,
    canEdit,
    docked,
    oncommit,
  }: {
    model: ZonePages;
    /** The measure's page. */
    p: number;
    /** The measure's index on its page. */
    z: number;
    canEdit: boolean;
    /** The side panel is docked as a sheet below the pages. */
    docked: boolean;
    /** Record a name's change as one undoable step. */
    oncommit: () => void;
  } = $props();

  const OPTIONS: {
    value: Division | undefined;
    long: string;
    short: string;
    title: string;
  }[] = [
    {
      value: undefined,
      long: "Nothing new",
      short: "None",
      title: "This measure continues the segment before it.",
    },
    {
      value: "section",
      long: "A section",
      short: "Section",
      title:
        "A named part within a movement, such as a minuet, a trio, an introduction, a waltz or a coda. Also a theme, an exposition, or another part you find useful.",
    },
    {
      value: "mdiv",
      long: "A movement",
      short: "Movement",
      title:
        "A new movement or a new variation, or a place where the braces, the grouping or the instruments are set anew. A system that only leaves out staves that rest is not one.",
    },
  ];

  const pages = $derived(model.pages);
  const outline = $derived(model.outline);
  const segment = $derived(outline.segments[outline.segmentOf[p][z]]);
  const movement = $derived(outline.movements[segment.movement - 1]);
  const division = $derived(divisionAt(pages, p, z));
  const locked = $derived(sectionLocked(p, z));
  const segmentLine = $derived(
    `${segment.label} · ${segment.measures} measure${segment.measures === 1 ? "" : "s"} · ${pageRange(segment.pages)}`,
  );
</script>

<!-- A name field: each keystroke sets the name on the segment's first
     measure; leaving the field records the step. -->
{#snippet nameField(
  label: string,
  level: Division,
  at: { p: number; z: number },
  value: string,
)}
  <label class="selgroup" for={`segname-${level}`}>{label}</label>
  <input
    id={`segname-${level}`}
    class="ctl"
    placeholder="e.g. Trio"
    {value}
    oninput={(e) => model.setName(at.p, at.z, level, e.currentTarget.value)}
    onchange={(e) => {
      model.setName(at.p, at.z, level, e.currentTarget.value.trim());
      oncommit();
    }}
  />
{/snippet}

{#snippet movementName()}
  {@render nameField("Movement name", "mdiv", movement.first, movement.name)}
{/snippet}
{#snippet sectionName()}
  {@render nameField("Section name", "section", segment.first, segment.name)}
{/snippet}

{#if canEdit}
  <div class="selprops">
    <p class="selgroup">This measure starts</p>
    <div class="selflags">
      <div
        class="seg"
        role="group"
        aria-label="This measure starts"
        title={locked
          ? "The first measure always starts the first movement"
          : undefined}
      >
        {#each OPTIONS as option (option.long)}
          <button
            type="button"
            class:on={division === option.value}
            aria-pressed={division === option.value}
            disabled={locked}
            title={locked ? undefined : option.title}
            onclick={() => model.setDivision(p, z, option.value)}
            ><span class="sellong">{option.long}</span><span class="selshort"
              >{option.short}</span
            ></button
          >
        {/each}
      </div>
    </div>
    {#if movement.divided && division === "section"}
      {@render sectionName()}
      {@render movementName()}
    {:else}
      {@render movementName()}
      {#if movement.divided}{@render sectionName()}{/if}
    {/if}
    {#if docked}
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
