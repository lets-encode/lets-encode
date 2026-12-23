<!--
  Wizard step 6: metadata describing the source as a whole — the physical
  manifestation the pieces were read from. Each piece copies this into its own
  header at the end, so it is collected once here rather than per piece.

  The committed pages stay in the material pane for reference — publisher and
  year sit on the title page. Switching the form to its XML view hands the
  material pane to the editor at full width; "Show the pages" swaps back
  without leaving the XML view.

  Nothing is committed by this step: the values stay in the browser until the
  final step writes them with the configuration and the piece MEIs.
-->
<script lang="ts">
  import { wizard, nextStep, previousStep } from "$lib/wizard.svelte.ts";
  import WizardCard from "./WizardCard.svelte";
  import MetadataForm from "./MetadataForm.svelte";
  import FacsimilePages from "./FacsimilePages.svelte";
  import ViewerToolbar from "./ViewerToolbar.svelte";
  import XmlEditor from "./XmlEditor.svelte";
  import { wizardLayout } from "$lib/wizard-layout.svelte.ts";

  let view = $state<"short" | "long" | "xml">("short");
  let xml = $state("");
  // In the XML view, the pages can be brought back without leaving it.
  let showPages = $state(false);
  let wrap = $state(true);

  // On phones and narrow windows the pages share the card with the form
  // behind a tab, and the XML editor stays inside the form.
  const inCard = $derived(wizardLayout.materialMode === "switch");
  const editing = $derived(view === "xml" && !showPages && !inCard);

  // Pre-fill the extent from the upload's page count — the full upload when it
  // is known, otherwise the committed pages. Editable like any other field.
  const knownPages = wizard.candidates.length || wizard.images.length;
  if (!wizard.source.extent.trim() && knownPages > 0) {
    wizard.source.extent = `${knownPages} page${knownPages === 1 ? "" : "s"}`;
  }

  // Whether the editor holds a well-formed <meiHead>, reported in its toolbar.
  let xmlValid = $state(true);
</script>

{#snippet material()}
  {#if editing}
    <div class="material-card">
      <ViewerToolbar>
        <span class="toolbar-name head-name">meiHead — source header</span>
        <span class="chip" class:chip-ok={xmlValid} class:chip-fail={!xmlValid}>
          <span class="chip-dot"></span>
          {xmlValid ? "Well-formed" : "Not a well-formed meiHead"}
        </span>
        {#snippet end()}
          <button
            type="button"
            class="tbtn"
            class:on={wrap}
            aria-pressed={wrap}
            onclick={() => (wrap = !wrap)}
          >
            Wrap lines
          </button>
          {#if wizard.images.length}
            <button
              type="button"
              class="tbtn"
              onclick={() => (showPages = true)}
            >
              Show the pages
            </button>
          {/if}
        {/snippet}
      </ViewerToolbar>
      <XmlEditor bind:value={xml} {wrap} fill />
    </div>
  {:else if view === "xml" && !inCard}
    <FacsimilePages pages={wizard.images}>
      {#snippet toolbar()}
        <button type="button" class="tbtn" onclick={() => (showPages = false)}>
          Show the editor
        </button>
      {/snippet}
    </FacsimilePages>
  {:else}
    <FacsimilePages pages={wizard.images} />
  {/if}
{/snippet}

<WizardCard
  step="source"
  heading="Describe the source"
  intro="All fields are optional. Pieces take over the composer, the instrumentation and the year of composition, a single piece also the title."
  status={view === "xml" ? "editing the XML" : "describing the source"}
  material={wizard.images.length || (view === "xml" && !inCard)
    ? material
    : undefined}
  panes={{
    form: "Metadata",
    material: "Pages",
    materialCount: wizard.images.length,
  }}
  onBack={previousStep}
  onNext={nextStep}
  navBlocked={xmlValid
    ? undefined
    : "The XML is not a well-formed meiHead. Correct it before leaving this step."}
>
  <MetadataForm
    bind:meta={wizard.source}
    bind:view
    bind:xml
    bind:xmlValid
    externalEditor={!inCard}
  />
</WizardCard>

<style>
  .head-name {
    color: var(--ink);
  }
</style>
