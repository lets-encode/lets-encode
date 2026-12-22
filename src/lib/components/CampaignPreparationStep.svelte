<!--
  Wizard step 8: whether the pieces go through optical music recognition,
  which decides how they get their measures and whether encoding starts from a
  draft, and the button that finishes the setup. Measure detection contacts the
  edirom detector for the pages of each piece prepared by measure detection
  when Create campaign is pressed; optical music
  recognition leaves the pages as they are — their staves and measures are
  found in each piece's measure correction task.

  A piece that starts from an uploaded encoding is always prepared by measure
  detection; the choice applies to the other pieces.

  Finishing creates the repository, builds the scores, the configuration and
  the tables and commits them with the pages (campaign-finish.svelte.ts).
-->
<script lang="ts">
  import { onDestroy } from "svelte";
  import { committedNote, wizard, previousStep } from "$lib/wizard.svelte.ts";
  import { auth } from "$lib/auth.svelte.ts";
  import {
    CampaignFinisher,
    finishSummary,
    preparationOf,
  } from "$lib/campaign-finish.svelte.ts";
  import type { Preparation } from "$lib/campaign-init.ts";
  import { campaignPieces, formatRanges } from "$lib/pieces.ts";
  import { pieceIdLabel } from "$lib/campaign-tables.ts";
  import WizardCard from "./WizardCard.svelte";
  import FacsimilePages from "./FacsimilePages.svelte";
  import Notice, { splitMessage } from "./Notice.svelte";
  import ProgressSteps from "./ProgressSteps.svelte";

  // How many of the campaign's pieces start from an uploaded encoding; the
  // choice applies to the others.
  const pieces = $derived(campaignPieces(wizard.pieces));
  const fromEncoding = $derived(
    pieces.filter((piece) => piece.encodingName).length,
  );
  // The encoding is divided by segment unless the setup is divided by page.
  const bySegment = $derived(wizard.divisionOverride !== "page");

  const OPTIONS: { id: Preparation; name: string; info: string }[] = $derived([
    {
      id: "measure-detection",
      name: "Measure detection",
      info:
        "Measure boxes are detected on the pages of each piece when you create the campaign and corrected by " +
        "volunteers in a measure-correction task. " +
        (bySegment
          ? "Volunteers then mark the movements and sections, and there is one encoding task per " +
            "segment. Encoding starts from empty measures. "
          : "Encoding starts from empty measures, with one encoding task per page. ") +
        "Page images are sent to the Edirom measure detector (measure-detector.edirom.de).",
    },
    {
      id: "omr-instruments",
      name: "Encoding starts from a recognised draft",
      info: bySegment
        ? "Measures and staves are detected. Volunteers correct the measures, mark the movements and " +
          "sections, correct the staves and name their instruments. There is one encoding task per segment, " +
          "which starts from the draft."
        : "Staves and measures are detected and corrected in a measure correction task, which also names the " +
          "instrument of every staff and transcribes the staves. " +
          "There is one encoding task per page. The first starts with a check of the clefs, key and " +
          "meter, and encoding starts from the draft.",
    },
  ]);
  const choosing = $derived(fromEncoding < pieces.length);
  // The pieces the choice applies to; with several, each can differ from it.
  const choosable = $derived(pieces.filter((piece) => !piece.encodingName));
  const LABELS: Record<Preparation, string> = {
    "measure-detection": "Measure detection",
    "omr-instruments": "Recognised draft (OMR)",
  };
  function chooseForAll() {
    for (const piece of wizard.pieces) delete piece.preparation;
    finisher.reset();
  }

  // A committed campaign keeps its preparation; only its name and its listing
  // are left to finish.
  const committed = $derived(committedNote());

  const finisher = new CampaignFinisher();
  onDestroy(() => finisher.cancel());
</script>

{#snippet choice(option: { id: Preparation; name: string; info: string })}
  <label
    class="option"
    class:on={wizard.preparation === option.id}
    title={committed}
  >
    <input
      type="radio"
      name="preparation"
      value={option.id}
      bind:group={wizard.preparation}
      onchange={chooseForAll}
      disabled={finisher.busy || committed !== undefined}
    />
    <span class="option-text">
      <span class="option-name">{option.name}</span>
      <span class="option-info">{option.info}</span>
    </span>
  </label>
{/snippet}

{#snippet material()}
  <FacsimilePages pages={wizard.images} />
{/snippet}

<WizardCard
  step="preparation"
  heading="Prepare the scores"
  intro={choosing
    ? "Choose how the pages are prepared for encoding: this cannot be changed once the campaign is created."
    : `The pieces start from your uploaded encodings. Measure boxes are detected on the pages of each piece when you create the campaign and corrected by volunteers, who then align the encoding with them. ${
        bySegment
          ? "They mark the movements and sections, and there is one encoding task per segment."
          : "There is one encoding task per page."
      } Page images are sent to the Edirom measure detector (measure-detector.edirom.de).`}
  status={committed
    ? "committed"
    : choosing
      ? "choosing the preparation"
      : "measure detection"}
  {material}
  panes={{
    form: "Options",
    material: "Pages",
    materialCount: wizard.images.length,
  }}
  onBack={previousStep}
  backDisabled={finisher.busy}
  onNext={() => finisher.run()}
  nextDisabled={finisher.busy}
  nextLabel={finisher.busy
    ? "Working…"
    : finisher.error
      ? "Try again"
      : committed
        ? "Finish the setup"
        : finisher.failedPages.length
          ? "Create campaign anyway"
          : "Create campaign"}
  nextIcon={finisher.busy ? null : finisher.error ? "arrow-right" : "check"}
  finish={!finisher.error}
>
  {#if choosing}
    <div class="options" role="radiogroup" aria-label="Preparation">
      {#each OPTIONS.filter((o) => !o.id.startsWith("omr")) as option (option.id)}
        {@render choice(option)}
      {/each}
      <div class="omr-group">
        <div class="omr-head">
          <div>
            <p class="omr-title">Optical music recognition (OMR)</p>
            <p class="omr-credit">
              Recognises the notes on the pages, so encoding starts from a
              draft. Page images are sent to the Musibot AI. Musibot is
              developed at the Prague Music Computing Group, part of UFAL
              (Faculty of Mathematics and Physics, Charles University), as part
              of the project OmniOMR.
            </p>
          </div>
          <div class="omr-logos">
            <img
              src="/assets/logos/pmcg.png"
              alt="Prague Music Computing Group"
              width="600"
              height="140"
            />
            <img
              src="/assets/logos/omniomr.png"
              alt="OmniOMR"
              width="400"
              height="305"
            />
          </div>
        </div>
        {#each OPTIONS.filter( (o) => o.id.startsWith("omr"), ) as option (option.id)}
          {@render choice(option)}
        {/each}
      </div>
    </div>
    {#if choosable.length > 1 || choosable.some((piece) => piece.preparation)}
      <div class="bypiece" role="group" aria-labelledby="bypiece-title">
        <p class="grouplabel" id="bypiece-title">Per piece</p>
        {#each choosable as piece (piece.id)}
          {@const name = piece.meta.title.trim() || pieceIdLabel(piece.id)}
          <label class="pieceline" title={committed}>
            <span class="piecename" title={name}>{name}</span>
            <select
              class="ctl"
              aria-label={`Preparation of ${name}`}
              value={preparationOf(piece)}
              onchange={(e) => {
                piece.preparation = e.currentTarget.value as Preparation;
                finisher.reset();
              }}
              disabled={finisher.busy || committed !== undefined}
            >
              {#each Object.entries(LABELS) as [id, label] (id)}
                <option value={id}>{label}</option>
              {/each}
            </select>
          </label>
        {/each}
      </div>
    {/if}
    {#if fromEncoding > 0}
      <p class="hint">
        {fromEncoding === 1
          ? "The piece that starts from an uploaded encoding is"
          : "The pieces that start from an uploaded encoding are"} prepared by measure
        detection, and every piece has one encoding task per {bySegment
          ? "segment"
          : "page"}.
      </p>
    {/if}
  {/if}
  {#snippet pinned()}
    {#if finisher.error}
      <Notice tone="err" {...splitMessage(finisher.error)} />
    {:else if finisher.failedPages.length}
      <Notice
        tone="warn"
        title={`Measure detection failed on ${finisher.failedPages.length === 1 ? "page" : "pages"} ${formatRanges(finisher.failedPages)}`}
        detail="The campaign is not created yet. A page without music can fail and needs no measures. On a page with music, volunteers draw the measure boxes themselves."
        action={{ label: "Detect again", run: () => finisher.detectAgain() }}
      />
    {:else if !finisher.busy && auth.user}
      <p class="finish-note">{finishSummary(auth.user.login)}</p>
    {/if}
    <!-- The question names the pages; the list beside it would push the
         buttons out of a low window. -->
    {#if !finisher.failedPages.length}
      <ProgressSteps log={finisher.log} />
    {/if}
  {/snippet}
</WizardCard>

<style>
  /* The preparation of each piece, under the choice for all. */
  .bypiece {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 16px;
  }
  .bypiece .grouplabel {
    margin: 0;
  }
  .pieceline {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 13.5px;
  }
  .piecename {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* The optical music recognition options in one box under a shared heading. */
  .omr-group {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px 16px 16px;
    background: var(--bg-inset);
    border: 1px solid var(--line);
    border-radius: 12px;
  }
  .omr-head {
    display: flex;
    align-items: flex-start;
    gap: 1.25rem;
    margin-bottom: 4px;
  }
  .omr-title {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
  }
  .omr-credit {
    margin: 3px 0 0;
    font-size: 12.5px;
    line-height: 1.5;
    color: var(--ink-soft);
  }
  .omr-logos {
    flex: none;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.6rem;
  }
  .omr-logos img {
    display: block;
    width: auto;
    height: 1.75rem;
  }
  .omr-logos img + img {
    height: 2.5rem;
  }
  /* The logos carry fixed colours, black lettering included; on the dark
     theme each is flattened to a cream silhouette. */
  :global([data-theme="dark"]) .omr-logos img {
    filter: brightness(0) invert(93%) sepia(11%) saturate(360%) hue-rotate(1deg)
      brightness(97%);
  }
  @media (max-width: 480px) {
    .omr-head {
      flex-direction: column;
    }
    .omr-logos {
      flex-direction: row;
    }
  }
</style>
