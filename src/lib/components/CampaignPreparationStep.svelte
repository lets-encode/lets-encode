<!--
  Wizard step 8: whether the pieces go through optical music recognition,
  which decides how they get their measures and whether encoding starts from a
  draft, and the button that finishes the setup. Measure detection contacts the
  edirom detector for the pages of each piece prepared by measure detection
  when Create campaign is pressed; optical music
  recognition leaves the pages as they are — their staves and measures are
  found in each piece's measure correction task.

  A piece that starts from an uploaded encoding is always prepared by measure
  detection; the choice applies to the other pieces. When every piece does,
  there is nothing to choose and the step only creates the campaign.

  Finishing creates the repository, builds the scores, the configuration and
  the tables and commits them with the pages (campaign-finish.svelte.ts).
-->
<script lang="ts">
  import { onDestroy } from "svelte";
  import { forgetCreation } from "$lib/campaign-creations.svelte.ts";
  import { committedNote, wizard, previousStep } from "$lib/wizard.svelte.ts";
  import { auth } from "$lib/auth.svelte.ts";
  import {
    PREPARATION_LABELS,
    detectionFailedTitle,
    finishSummary,
    openFinisher,
    preparationOf,
  } from "$lib/campaign-finish.svelte.ts";
  import type { Preparation } from "$lib/campaign-init.ts";
  import { campaignPieces, pieceName } from "$lib/pieces.ts";
  import WizardCard from "./WizardCard.svelte";
  import Notice, { splitMessage } from "./Notice.svelte";
  import ProgressSteps from "./ProgressSteps.svelte";
  import { wizardLayout } from "$lib/wizard-layout.svelte.ts";

  // How many of the campaign's pieces start from an uploaded encoding; the
  // choice applies to the others.
  const pieces = $derived(campaignPieces(wizard.pieces));
  const fromEncoding = $derived(
    pieces.filter((piece) => piece.encodingName).length,
  );
  // The two choices, each with the same three facts.
  const OPTIONS: { id: Preparation; facts: [label: string, text: string][] }[] =
    [
      {
        id: "measure-detection",
        facts: [
          ["Volunteers correct", "the detected measures"],
          ["Encoding starts from", "empty measures"],
          ["Page images are sent to", "the Edirom measure detector"],
        ],
      },
      {
        id: "omr-instruments",
        facts: [
          [
            "Volunteers correct",
            "the detected measures, staves and instrument names",
          ],
          ["Encoding starts from", "a draft with the recognised notes"],
          ["Page images are sent to", "the Musibot AI"],
        ],
      },
    ];
  const choosing = $derived(fromEncoding < pieces.length);
  // The pieces the choice applies to; with several, each can differ from it.
  const choosable = $derived(pieces.filter((piece) => !piece.encodingName));
  function chooseForAll() {
    for (const piece of wizard.pieces) delete piece.preparation;
    finisher.reset();
  }

  // A committed campaign keeps its preparation; only its name and its listing
  // are left to finish.
  const committed = $derived(committedNote());

  // The creation goes on when this step is left. One that is not running is
  // forgotten once an earlier step is opened, where its entries can change.
  const finisher = openFinisher();
  const hide = finisher.show();
  onDestroy(() => {
    hide();
    if (!finisher.busy && wizard.step !== "preparation")
      forgetCreation(finisher.id);
  });
</script>

{#snippet choice({ id, facts }: (typeof OPTIONS)[number])}
  <label class="option" class:on={wizard.preparation === id} title={committed}>
    <input
      type="radio"
      name="preparation"
      value={id}
      bind:group={wizard.preparation}
      onchange={chooseForAll}
      disabled={finisher.busy || committed !== undefined}
    />
    <span class="option-text">
      <span class="option-name">{PREPARATION_LABELS[id]}</span>
      {#each facts as [label, text] (label)}
        <span class="fact"><span class="key">{label}</span> {text}</span>
      {/each}
    </span>
  </label>
{/snippet}

{#snippet summary()}
  {#if auth.user}
    <dl class="summary">
      {#each finishSummary(auth.user.login) as [label, value] (label)}
        <div>
          <dt>{label}</dt>
          <dd title={value}>{value}</dd>
        </div>
      {/each}
    </dl>
  {/if}
{/snippet}

<WizardCard
  step="preparation"
  heading={choosing ? "Prepare the scores" : "Create the campaign"}
  intro={choosing
    ? "How the pages are prepared for encoding. This cannot be changed later."
    : undefined}
  status={committed
    ? "committed"
    : choosing
      ? "choosing the preparation"
      : "measure detection"}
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
    <div class="options pair" role="radiogroup" aria-label="Preparation">
      {#each OPTIONS as option (option.id)}
        {@render choice(option)}
      {/each}
    </div>
    {#if choosable.length > 1 || choosable.some((piece) => piece.preparation)}
      <div class="bypiece" role="group" aria-labelledby="bypiece-title">
        <p class="grouplabel" id="bypiece-title">Per piece</p>
        {#each choosable as piece (piece.id)}
          {@const label = pieceName(wizard.pieces, piece, wizard.source)}
          <label class="pieceline" title={committed}>
            <span class="piecename" title={label}>{label}</span>
            <select
              class="ctl"
              aria-label={`Preparation of ${label}`}
              value={preparationOf(piece)}
              onchange={(e) => {
                piece.preparation = e.currentTarget.value as Preparation;
                finisher.reset();
              }}
              disabled={finisher.busy || committed !== undefined}
            >
              {#each Object.entries(PREPARATION_LABELS) as [id, label] (id)}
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
        detection.
      </p>
    {/if}
    <div class="credit">
      <p class="hint">
        Musibot is developed at the Prague Music Computing Group, part of UFAL
        (Faculty of Mathematics and Physics, Charles University), as part of the
        project OmniOMR.
      </p>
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
  {:else if !committed}
    <p class="detection">
      The measures are detected on the pages, then volunteers correct them. Page
      images are sent to the Edirom measure detector.
    </p>
  {/if}
  <!-- A low window has no room for it below the choices' own scrolling. -->
  {#if wizardLayout.short && !committed}
    <div class="inbody">{@render summary()}</div>
  {/if}
  {#snippet pinned()}
    {#if finisher.error}
      <Notice tone="err" {...splitMessage(finisher.error)} />
    {:else if finisher.failedPages.length}
      <Notice
        tone="warn"
        title={detectionFailedTitle(finisher.failedPages)}
        detail="The campaign is not created yet. A page without music can fail and needs no measures. On a page with music, volunteers draw the measure boxes themselves."
        action={{ label: "Detect again", run: () => finisher.detectAgain() }}
      />
    {:else if finisher.busy}
      <p class="finish-note">
        The campaign is created in this tab. You can open other pages of Let's
        Encode! meanwhile; keep the tab open.
      </p>
    {:else if committed}
      <p class="finish-note">{committed}</p>
    {:else if !wizardLayout.short}
      {@render summary()}
    {/if}
    <!-- The question names the pages; the list beside it would leave a low
         window no room for the body. -->
    {#if !finisher.failedPages.length}
      <ProgressSteps log={finisher.log} />
    {/if}
  {/snippet}
</WizardCard>

<style>
  /* What the campaign's creation does, when there is nothing to choose; set
     as the intro of the other steps (WizardWorkCard.svelte). */
  .detection {
    margin: 8px 0 0;
    font-size: 14px;
    line-height: 1.5;
    color: var(--ink-soft);
  }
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
  /* The two choices side by side where the card has room for both. */
  .pair {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
  }
  .fact {
    display: block;
    margin-top: 6px;
    font-size: 12.5px;
    line-height: 1.45;
    color: var(--ink);
  }
  .fact .key {
    display: block;
    color: var(--ink-faint);
  }
  .credit {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 18px;
    margin-top: 14px;
  }
  .credit .hint {
    flex: 1 1 300px;
    margin: 0;
    line-height: 1.5;
  }
  .credit img {
    flex: none;
    width: auto;
    height: 24px;
  }
  .credit img + img {
    height: 34px;
  }
  /* What is created, above the card's edge so that it stays in view. */
  .summary {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
    gap: 8px 18px;
    margin: 0;
    padding-top: 14px;
    border-top: 1px solid var(--line);
    font-size: 13px;
  }
  .inbody {
    margin-top: 14px;
  }
  .summary div {
    min-width: 0;
  }
  .summary dt {
    font-size: 11.5px;
    color: var(--ink-faint);
  }
  .summary dd {
    margin: 1px 0 0;
    overflow-wrap: anywhere;
  }
  /* Phones: one line per entry, so the choices above keep their room. */
  @media (max-width: 599px) {
    .summary {
      gap: 3px;
      padding-top: 10px;
      font-size: 12.5px;
    }
    .summary div {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 12px;
    }
    .summary dt {
      flex: none;
    }
    .summary dd {
      margin: 0;
      text-align: right;
    }
  }
  /* The logos carry fixed colours, black lettering included; on the dark
     theme each is flattened to a cream silhouette. */
  :global([data-theme="dark"]) .credit img {
    filter: brightness(0) invert(93%) sepia(11%) saturate(360%) hue-rotate(1deg)
      brightness(97%);
  }
</style>
