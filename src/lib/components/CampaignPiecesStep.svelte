<!--
  Wizard step 7: the works within the source. Each piece gets its own metadata
  and the regions of the pages it covers, and can start from an uploaded
  encoding.

  The step opens with a single piece covering every page — starting from the
  uploaded encoding when there is exactly one — so a source holding one work
  needs no editing here.
-->
<script lang="ts">
  import { onDestroy } from "svelte";
  import { classifyUpload, imageSize } from "$lib/prepare-images.ts";
  import {
    campaignPieces,
    copyMetadata,
    coverPages,
    createPiece,
    formatRanges,
    initialPieces,
    pagesCovered,
    pieceColour,
    startFromEncoding,
    suggestEncoding,
  } from "$lib/pieces.ts";
  import { encodingSize } from "$lib/encoding-align.ts";
  import {
    wizard,
    nextStep,
    piecesSummary,
    previousStep,
    uploadKeyOf,
  } from "$lib/wizard.svelte.ts";
  import WizardCard from "./WizardCard.svelte";
  import ConfirmInline from "./ConfirmInline.svelte";
  import Icon from "./Icon.svelte";
  import MetadataForm from "./MetadataForm.svelte";
  import Notice, { splitMessage } from "./Notice.svelte";
  import PieceZoneEditor from "./PieceZoneEditor.svelte";
  import { wizardLayout } from "$lib/wizard-layout.svelte.ts";
  import { pieceIdLabel } from "$lib/campaign-tables.ts";

  let selected = $state(0);

  // Seed the pieces the first time the step is opened, and again after a new
  // upload has dropped them; returning from a later step must not discard
  // edits.
  const seeded = !wizard.pieces.length;
  if (seeded) {
    wizard.pieces = initialPieces(
      wizard.encodings.map((encoding) => encoding.name),
    );
    wizard.piecesUpload = wizard.uploadKey;
  }
  onDestroy(() => (wizard.piecesRedone = false));

  // The pages the editor draws on: object URLs over the prepared page images,
  // with the pixel size the regions are expressed in. A superseded set is
  // released once its replacement is on screen; the live set on destroy.
  let liveUrls: string[] = [];
  let pages = $state<{ url: string; width: number; height: number }[]>([]);
  // Why the page images could not be measured, naming the page.
  let pagesError = $state<string | null>(null);
  $effect(() => {
    const images = wizard.images;
    let cancelled = false;
    (async () => {
      // The sizes are read first; the object URLs are made only for a set
      // that is shown.
      let sizes: { width: number; height: number }[];
      try {
        sizes = await Promise.all(
          images.map((image, i) =>
            imageSize(image.blob).catch((e: Error) => {
              throw new Error(
                `The size of page ${i + 1} (${image.path}) could not be read: ${e.message}`,
              );
            }),
          ),
        );
      } catch (e) {
        if (!cancelled) pagesError = (e as Error).message;
        return;
      }
      // Superseded before it was ever shown.
      if (cancelled) return;
      pagesError = null;
      const built = images.map((image, i) => ({
        url: URL.createObjectURL(image.blob),
        ...sizes[i],
      }));
      pages = built;
      liveUrls.forEach((url) => URL.revokeObjectURL(url));
      liveUrls = built.map((page) => page.url);
    })();
    return () => {
      cancelled = true;
    };
  });
  onDestroy(() => liveUrls.forEach((url) => URL.revokeObjectURL(url)));

  // A freshly seeded single piece is the whole source: it starts with every
  // page, once the page sizes are known.
  let autoCovered = false;
  $effect(() => {
    if (!seeded || autoCovered || !pages.length) return;
    autoCovered = true;
    if (wizard.pieces.length !== 1 || wizard.pieces[0].zones.length) return;
    coverPages(
      wizard.pieces,
      0,
      pages.map((_, i) => i),
      pages,
    );
  });

  function addPiece() {
    wizard.pieces = [...wizard.pieces, createPiece(wizard.pieces)];
    selected = wizard.pieces.length - 1;
  }

  // Uploaded encodings no piece starts from.
  const unusedEncodings = $derived(
    wizard.encodings.filter(
      (encoding) =>
        !wizard.pieces.some((p) => p.encodingName === encoding.name),
    ),
  );

  function removeEncoding(name: string) {
    const oldKey = wizard.uploadKey;
    wizard.encodings = wizard.encodings.filter((e) => e.name !== name);
    wizard.files = wizard.files.filter(
      (f) => !(classifyUpload(f) === "encoding" && f.name === name),
    );
    if (oldKey) {
      const nextKey = uploadKeyOf(wizard.files, wizard.iiifManifestUrl.trim());
      wizard.uploadKey = nextKey;
      if (wizard.piecesUpload === oldKey) wizard.piecesUpload = nextKey;
    }
  }

  // The unused encoding the selected piece most likely starts from.
  const suggested = $derived(
    suggestEncoding(
      wizard.pieces,
      selected,
      wizard.encodings.map((e) => e.name),
    ) ?? "",
  );

  // "N measures, M staves" for an uploaded encoding; "" when it is gone.
  function factsOf(name: string): string {
    const encoding = wizard.encodings.find((e) => e.name === name);
    if (!encoding) return "";
    const { measures, staves } = encodingSize(encoding.mei);
    return `${measures} measure${measures === 1 ? "" : "s"}, ${staves} ${staves === 1 ? "staff" : "staves"}`;
  }

  // Removing a piece is confirmed in place: the button turns into a question
  // with Remove and Cancel, so an accidental press is not already a loss.
  let confirmingRemove = $state<string | null>(null);

  function removePiece(index: number) {
    confirmingRemove = null;
    wizard.pieces = wizard.pieces.filter((_, i) => i !== index);
    selected = Math.max(0, Math.min(selected, wizard.pieces.length - 1));
  }

  // Bulk page actions, always scoped to the selected piece.
  // The notice describes the regions as they were when the button was
  // pressed, so it is shown only until a region or the selection changes.
  let bulkNotice = $state<{ text: string; regions: string } | null>(null);
  const regionsKey = $derived(
    `${selected}|${JSON.stringify(wizard.pieces.map((p) => p.zones))}`,
  );

  function assignAllPages() {
    const { blocked, blockers } = coverPages(
      wizard.pieces,
      selected,
      pages.map((_, i) => i),
      pages,
    );
    const one = blocked.length === 1;
    const text = blocked.length
      ? `Page${one ? "" : "s"} ${formatRanges(blocked.map((s) => s + 1))} ${one ? "has" : "have"} ` +
        `regions of ${blockers.join(", ")}. Remove them first to give ` +
        `${one ? "the page" : "those pages"} to ${label}.`
      : null;
    bulkNotice = text ? { text, regions: regionsKey } : null;
  }

  function clearRegions() {
    bulkNotice = null;
    const piece = wizard.pieces[selected];
    if (piece) piece.zones = [];
  }

  function copyFromPiece(index: number) {
    const from = wizard.pieces[index];
    if (!from || index === selected) return;
    // The title names this piece, so it is the one field not carried over.
    const title = wizard.pieces[selected].meta.title;
    wizard.pieces[selected].meta = { ...copyMetadata(from.meta), title };
  }

  function copyFromSource() {
    // The title names this piece, so a title already given stays; an empty one
    // takes the source's.
    const title =
      wizard.pieces[selected].meta.title.trim() || wizard.source.title;
    wizard.pieces[selected].meta = { ...copyMetadata(wizard.source), title };
  }

  const piece = $derived(wizard.pieces[selected]);
  const label = $derived(
    piece ? piece.meta.title.trim() || pieceIdLabel(piece.id) : "",
  );
  const covered = $derived(piece ? pagesCovered(piece) : []);
  // A piece with no regions would produce no tasks at all, so it blocks
  // continuing unless marked as having none on purpose.
  const unmarked = $derived(
    wizard.pieces.filter((p) => p.zones.length === 0 && !p.noRegions),
  );

  const labelOf = (p: (typeof wizard.pieces)[number]) =>
    p.meta.title.trim() || pieceIdLabel(p.id);
  const rangeOf = (p: (typeof wizard.pieces)[number]) => {
    const on = pagesCovered(p);
    if (on.length) return `pages ${formatRanges(on.map((s) => s + 1))}`;
    return p.noRegions ? "no regions, on purpose" : "no regions";
  };

  // Pieces marked as having no regions are left out of the campaign, which
  // needs at least one.
  const noPiece = $derived(!campaignPieces(wizard.pieces).length);

  // Where the pages are, for the hints that send the user to them.
  const wherePages = $derived(
    {
      side: "in the pane on the left",
      stacked: "in the pane above",
      switch: "under Pages",
    }[wizardLayout.materialMode],
  );

  // Whether the selected piece's XML view holds a well-formed <meiHead>.
  // While it does not, nothing that leaves the piece is available.
  let xmlValid = $state(true);
  const xmlBlock = $derived(
    xmlValid
      ? undefined
      : `The XML of ${label} is not a well-formed meiHead. Correct it before leaving it.`,
  );

  function selectPiece(index: number) {
    selected = index;
    bulkNotice = null;
    confirmingRemove = null;
  }
</script>

{#snippet material()}
  <PieceZoneEditor
    bind:pieces={wizard.pieces}
    {pages}
    selectedPiece={selected}
    onselect={selectPiece}
    selectBlocked={xmlBlock}
  />
{/snippet}

<WizardCard
  step="pieces"
  heading="Mark the pieces"
  intro="The separate works in this source. Each becomes its own score and its own set of tasks."
  status={piecesSummary()}
  material={pages.length ? material : undefined}
  panes={{
    form: "Pieces",
    formCount: wizard.pieces.length,
    material: "Pages",
    materialCount: pages.length,
    materialFirst: true,
  }}
  onBack={previousStep}
  navBlocked={xmlBlock}
  onNext={nextStep}
  nextDisabled={noPiece || unmarked.length > 0 || unusedEncodings.length > 0}
  nextReason={unmarked.length && pages.length
    ? `${unmarked.map(labelOf).join(", ")} ${unmarked.length === 1 ? "has" : "have"} no regions marked, so ${unmarked.length === 1 ? "it" : "they"} would produce no tasks. Mark regions, or mark the piece as having no regions on purpose, to continue.`
    : unusedEncodings.length
      ? `${unusedEncodings.map((e) => e.name).join(", ")} ${unusedEncodings.length === 1 ? "belongs" : "belong"} to no piece. Use ${unusedEncodings.length === 1 ? "it" : "each"} for a piece or remove ${unusedEncodings.length === 1 ? "it" : "them"} to continue.`
      : noPiece
        ? "Every piece is marked as having no regions on purpose, so the campaign would have no tasks. Mark regions for at least one piece to continue."
        : undefined}
>
  <div class="pieces-head">
    <span class="grouplabel pieces-count"
      >Pieces <span class="countpill">{wizard.pieces.length}</span></span
    >
    <button
      type="button"
      class="btn"
      onclick={addPiece}
      disabled={xmlBlock !== undefined}
      title={xmlBlock}><Icon name="plus" />Add piece</button
    >
  </div>

  <div class="pieces">
    {#each wizard.pieces as p, i (p.id)}
      <div
        class="piece"
        class:selected={selected === i}
        style="--piece: {pieceColour(i)}"
      >
        <div class="piece-row">
          <button
            type="button"
            class="piece-head"
            onclick={() => selectPiece(i)}
            disabled={xmlBlock !== undefined && selected !== i}
            title={selected !== i ? xmlBlock : undefined}
          >
            <span class="swatch"></span>
            <span class="name" class:plain={selected !== i}>{labelOf(p)}</span>
            <span class="range">{rangeOf(p)}</span>
          </button>
          {#if wizard.pieces.length > 1}
            {#if confirmingRemove !== p.id}
              <button
                type="button"
                class="btn btn-icon btn-small btn-danger press-touch delete"
                onclick={() => (confirmingRemove = p.id)}
                aria-label="Remove {labelOf(p)}"
                title="Remove this piece"
              >
                <Icon name="trash" />
              </button>
            {/if}
          {/if}
        </div>
        {#if p.encodingName}
          <div class="piece-encoding">
            <span class="hint"
              >Starts from <code>{p.encodingName}</code> · {factsOf(
                p.encodingName,
              )}</span
            >
            <button
              type="button"
              class="btn btn-small"
              title="The encoding belongs to no piece again."
              onclick={() => startFromEncoding(wizard.pieces, i, undefined)}
            >
              Detach
            </button>
          </div>
        {/if}
        {#if confirmingRemove === p.id}
          <div class="ask">
            <ConfirmInline
              question={`Remove ${labelOf(p)}?`}
              confirm="Remove"
              onconfirm={() => removePiece(i)}
              oncancel={() => (confirmingRemove = null)}
            />
          </div>
        {/if}
        {#if selected === i && pages.length}
          <div class="piece-actions">
            <button
              type="button"
              class="btn btn-small"
              onclick={assignAllPages}
            >
              Assign all pages
            </button>
            <button
              type="button"
              class="btn btn-small"
              onclick={clearRegions}
              disabled={!p.zones.length}
            >
              Clear regions
            </button>
            {#if !p.zones.length}
              <button
                type="button"
                class="chip-switch"
                class:on={p.noRegions}
                aria-pressed={p.noRegions}
                onclick={() => (wizard.pieces[i].noRegions = !p.noRegions)}
                title="This piece covers no regions of the source on purpose; it gets no tasks."
              >
                No regions on purpose
              </button>
            {/if}
          </div>
          {#if bulkNotice?.regions === regionsKey}
            <p class="msg-warn bulk-notice" role="status">{bulkNotice.text}</p>
          {/if}
        {/if}
      </div>
    {/each}
  </div>

  {#if unusedEncodings.length}
    <div class="unused">
      <span class="grouplabel"
        >Encodings without a piece <span class="countpill"
          >{unusedEncodings.length}</span
        ></span
      >
      {#each unusedEncodings as encoding (encoding.name)}
        <div class="unused-row">
          <code class="unused-name" title={encoding.name}>{encoding.name}</code>
          <span class="unused-facts">{factsOf(encoding.name)}</span>
          {#if suggested === encoding.name}
            <span
              class="chip"
              title="From the piece's title and the order of the file names."
              >Suggested</span
            >
          {/if}
          <button
            type="button"
            class="btn btn-small"
            disabled={!piece || !!piece.encodingName}
            title={piece?.encodingName
              ? `${label} already starts from an encoding.`
              : `${label} starts from this encoding: its measures are placed into the piece's measures once they are corrected.`}
            onclick={() =>
              startFromEncoding(wizard.pieces, selected, encoding.name)}
          >
            Use for {label}
          </button>
          <button
            type="button"
            class="btn btn-icon btn-small btn-danger press-touch"
            onclick={() => removeEncoding(encoding.name)}
            aria-label="Remove {encoding.name}"
            title="Remove this encoding from the setup"
          >
            <Icon name="trash" />
          </button>
        </div>
      {/each}
    </div>
  {/if}

  {#if piece}
    <div class="piece-meta" style="--piece: {pieceColour(selected)}">
      <MetadataForm
        bind:meta={wizard.pieces[selected].meta}
        bind:xmlValid
        variant="piece"
      >
        {#snippet heading()}
          <span class="meta-for">
            Metadata for <span style="color: {pieceColour(selected)}"
              >{label}</span
            >
          </span>
        {/snippet}
        {#snippet subhead()}
          <div class="copy-row">
            <button type="button" class="btn" onclick={copyFromSource}>
              Copy from the source
            </button>
            {#if wizard.pieces.length > 1}
              <select
                class="ctl copy-select"
                value=""
                aria-label="Copy the metadata from another piece"
                onchange={(e) => {
                  const el = e.currentTarget;
                  copyFromPiece(Number(el.value));
                  el.value = "";
                }}
              >
                <option value="" disabled>Copy from piece…</option>
                {#each wizard.pieces as other, i (other.id)}
                  {#if i !== selected}
                    <option value={i}>{labelOf(other)}</option>
                  {/if}
                {/each}
              </select>
            {/if}
          </div>
        {/snippet}
      </MetadataForm>

      <p class="covered">
        <strong style="color: {pieceColour(selected)}">{label}</strong>
        {#if covered.length}
          covers page{covered.length === 1 ? "" : "s"}
          {formatRanges(covered.map((p) => p + 1))}. Adjust its regions {wherePages}.
        {:else if piece.noRegions}
          covers no regions on purpose and gets no tasks.
        {:else}
          has no regions marked yet. Mark them {wherePages}.
        {/if}
      </p>
    </div>
  {:else}
    <p class="covered">Add a piece to describe what this campaign encodes.</p>
  {/if}

  {#snippet pinned()}
    {#if pagesError}
      <Notice tone="err" {...splitMessage(pagesError)} />
    {/if}
    {#if wizard.piecesRedone}
      <p class="msg-warn" role="status">
        The upload changed, so the pieces were set up again.
      </p>
    {/if}
  {/snippet}
</WizardCard>

<style>
  .pieces-head {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 16px;
  }
  .pieces-count {
    flex: 1;
  }
  .pieces {
    display: grid;
    gap: 7px;
    margin-top: 9px;
  }
  .piece {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 8px;
    overflow: hidden;
  }
  @media (hover: hover) {
    .piece:hover:not(.selected) {
      border-color: var(--accent);
    }
  }
  .piece.selected {
    border: 1.5px solid var(--piece);
    background: color-mix(in srgb, var(--piece) 7%, var(--card));
  }
  .piece-row {
    display: flex;
    align-items: center;
  }
  .piece-head {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    box-sizing: border-box;
    cursor: pointer;
    font: inherit;
    color: inherit;
    text-align: left;
    padding: 9px 12px;
    background: none;
    border: none;
  }
  .swatch {
    flex: none;
    width: 13px;
    height: 13px;
    border-radius: 3px;
    background: var(--piece);
  }
  .name {
    flex: 1;
    font-size: 13.5px;
    font-weight: 600;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name.plain {
    color: var(--ink-soft);
  }
  .range {
    font-size: 11.5px;
    color: var(--ink-faint);
    white-space: nowrap;
  }
  .delete {
    margin-right: 10px;
  }
  .ask {
    padding: 0 12px 10px 35px;
  }
  .piece-actions {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    padding: 0 12px 10px 35px;
  }
  /* The switch takes the piece's colour in place of the stage's. */
  .piece-actions .chip-switch {
    --st: var(--piece);
    --st-tint: color-mix(in srgb, var(--piece) 16%, var(--card));
    --st-tint-hover: color-mix(in srgb, var(--piece) 24%, var(--card));
  }
  .bulk-notice {
    margin: 0;
    padding: 0 12px 10px 35px;
    font-size: 11.5px;
  }
  .meta-for {
    font-size: 13px;
    font-weight: 600;
  }
  .copy-row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 11px;
  }
  /* Styled as a pill, like the copy button beside it. */
  .copy-select {
    max-width: 220px;
  }
  /* The selected piece's metadata, framed in the piece's colour like its
     entry in the list above. */
  .piece-meta {
    margin-top: 16px;
    padding: 0 14px 14px;
    border: 1.5px solid var(--piece);
    border-radius: 10px;
    background: color-mix(in srgb, var(--piece) 5%, var(--card));
  }
  .covered {
    margin: 12px 0 0;
    font-size: 12px;
    color: var(--ink-faint);
  }
  .piece-encoding {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 12px 10px 35px;
  }
  .piece-encoding .hint {
    flex: 1;
    min-width: 0;
    margin: 0;
    overflow-wrap: anywhere;
  }
  .unused {
    display: grid;
    gap: 7px;
    margin-top: 16px;
  }
  /* The file name on a line of its own, cut short where it is too long;
     below it the file's size and the controls. */
  .unused-row {
    display: grid;
    grid-template-columns: 1fr auto auto auto;
    align-items: center;
    gap: 6px 8px;
    padding: 8px 12px;
    border: 1px dashed var(--line-strong);
    border-radius: 8px;
  }
  .unused-name {
    grid-column: 1 / -1;
    min-width: 0;
    font-size: 12px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .unused-facts {
    font-size: 12px;
    color: var(--ink-soft);
  }
</style>
