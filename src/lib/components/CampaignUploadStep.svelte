<!--
  Wizard step 4: what the campaign is built from — page images, PDFs or a IIIF
  manifest, and optionally existing encodings. A campaign needs page images.

  Continuing reads the upload: a PDF is rasterised to one page per document page,
  a manifest's canvases are listed, and each page gets a small preview. Nothing
  is fetched at committing size — the next step chooses which of these pages the
  campaign keeps. Reading a long
  source is the expensive part of this step, so coming back to it and continuing
  again with the same upload keeps the pages already read. An upload with
  encodings that have something to check stays on this step once it is read,
  with the report on them, and Continue goes on from there.
-->
<script lang="ts">
  import { tick } from "svelte";
  import { provider } from "$lib/forge/config.ts";
  import { encodingReport, licenceNote } from "$lib/encoding-report.ts";
  import { counted } from "$lib/util.ts";
  import {
    EncodingsRefused,
    classifyUpload,
    prepareCandidates,
    fetchIiifCanvases,
    iiifAddress,
    type IiifCanvas,
  } from "$lib/prepare-images.ts";
  import {
    wizard,
    currentSetup,
    nextStep,
    previousStep,
    uploadKeyOf,
    COPYRIGHT_ACKNOWLEDGEMENT,
  } from "$lib/wizard.svelte.ts";
  import { ProgressLog } from "$lib/progress-log.svelte.ts";
  import WizardCard from "./WizardCard.svelte";
  import EncodingReports from "./EncodingReports.svelte";
  import FileDropzone from "./FileDropzone.svelte";
  import Icon from "./Icon.svelte";
  import Notice, { splitMessage } from "./Notice.svelte";
  import ProgressSteps from "./ProgressSteps.svelte";
  import { wizardLayout } from "$lib/wizard-layout.svelte.ts";

  let busy = $state(false);
  // Why the last read stopped, until the upload changes.
  let failure = $state.raw<{ text: string; upload: string } | null>(null);
  // Why the manifest could not be read, until its address changes.
  let manifestFailure = $state.raw<{ text: string; url: string } | null>(null);
  let manifestField = $state<HTMLInputElement>();
  // The encodings the last read refused, each with the reason, until they are
  // removed from the upload.
  let lastRefused = $state<EncodingsRefused["files"]>([]);
  const refused = $derived(
    lastRefused.filter(({ name }) => wizard.files.some((f) => f.name === name)),
  );
  // The encodings that were converted from an older MEI version.
  const converted = $derived(
    wizard.encodings.filter(
      ({ name, warning }) =>
        warning && wizard.files.some((f) => f.name === name),
    ),
  );
  const log = new ProgressLog();

  const manifestUrl = $derived(wizard.iiifManifestUrl.trim());
  const hasUpload = $derived(wizard.files.length > 0 || manifestUrl !== "");
  // Without new material the pages chosen earlier (or kept with a continued
  // setup) go on to the next steps.
  const kept = $derived(wizard.images.length);
  // Why Continue waits. A campaign needs page images, uploaded now or kept
  // earlier; the acknowledgement is about material being published, so it is
  // asked for only when there is some.
  const blocked = $derived.by(() => {
    if (!hasUpload)
      return kept ? undefined : "Add page images, a PDF or a IIIF manifest.";
    if (
      !manifestUrl &&
      !kept &&
      wizard.files.every((f) => classifyUpload(f) === "encoding")
    )
      return "Add page images or a PDF: an encoding alone is not enough.";
    if (!wizard.copyrightAccepted)
      return "Confirm your right to publish the materials.";
    return undefined;
  });
  const continueLabel = $derived(
    busy
      ? "Working…"
      : !hasUpload && kept
        ? `Keep ${counted(kept, "page")}`
        : "Continue",
  );

  // What the rail reports while this step is open.
  const railStatus = $derived.by(() => {
    const parts: string[] = [];
    if (wizard.files.length)
      parts.push(
        `${wizard.files.length} file${wizard.files.length === 1 ? "" : "s"} added`,
      );
    if (manifestUrl) parts.push("IIIF manifest");
    return parts.join(" · ") || "adding material";
  });

  // What the pages already read were read from. A file is identified by name,
  // size and modification time, so a changed file of the same name and size
  // is read again.
  const uploadKey = $derived(uploadKeyOf(wizard.files, manifestUrl));
  const error = $derived(failure?.upload === uploadKey ? failure.text : null);
  const manifestError = $derived(
    manifestFailure?.url === manifestUrl ? manifestFailure.text : null,
  );

  // The report on each encoding, until the upload differs from the one read.
  const reported = $derived(
    hasUpload && wizard.uploadKey === uploadKey
      ? wizard.encodings.flatMap(({ name, report }) =>
          report ? [{ name, report }] : [],
        )
      : [],
  );
  let reports = $state<HTMLDivElement>();

  /** The report on an encoding. One that fails leaves the encoding accepted. */
  function reportOn(mei: string, pages: string[]) {
    try {
      return encodingReport(mei, pages);
    } catch (err) {
      console.error("Encoding report failed:", (err as Error).message);
      return undefined;
    }
  }

  async function continueToNextStep() {
    failure = null;
    manifestFailure = null;
    lastRefused = [];
    if (!hasUpload) {
      wizard.candidates = [];
      wizard.uploadKey = "";
      log.clear();
      nextStep();
      return;
    }
    // The same upload as last time: its pages are still held, previews and all.
    if (wizard.uploadKey === uploadKey && uploadKey !== "") {
      nextStep();
      return;
    }

    busy = true;
    log.clear();
    // The read belongs to this setup and to the material added when it began.
    const setup = currentSetup();
    const key = uploadKey;
    const url = manifestUrl;
    try {
      let canvases: IiifCanvas[] = [];
      if (url) {
        log.step("Reading the IIIF manifest");
        try {
          canvases = await fetchIiifCanvases(url, provider.brokerUrl);
        } catch (err) {
          console.error("Reading the manifest failed:", (err as Error).message);
          manifestFailure = { text: (err as Error).message, url };
          log.clear();
          busy = false;
          await tick();
          manifestField?.focus();
          return;
        }
        log.detail(counted(canvases.length, "page"));
      }

      const prepared = await prepareCandidates(
        wizard.files,
        canvases,
        ({ step, detail }) => {
          if (step) log.step(step);
          if (detail) log.detail(detail);
        },
        { brokerUrl: provider.brokerUrl },
      );
      busy = false;
      if (setup !== currentSetup()) return;
      // Every page with a preview is kept to begin with, so an upload that is
      // all of the source needs no choosing.
      wizard.candidates = prepared.candidates.map((page) => ({
        ...page,
        include: page.preview !== null,
      }));
      // An upload of encodings alone goes with the pages kept earlier.
      const pages = prepared.candidates.length
        ? prepared.candidates.map(({ source }) =>
            source.kind === "iiif" ? iiifAddress(source.canvas) : "",
          )
        : wizard.images.map(({ iiif }) => iiif ?? "");
      wizard.encodings = prepared.encodings.map((encoding) => ({
        ...encoding,
        report: reportOn(encoding.mei, pages),
      }));
      wizard.uploadKey = key;
      // Pieces set up for another upload are set up again from this one.
      if (wizard.pieces.length && key !== wizard.piecesUpload) {
        wizard.pieces = [];
        wizard.piecesRedone = true;
      }

      log.done();
      // What there is to check is shown before the wizard goes on; Continue
      // again does.
      if (
        !wizard.encodings.some(
          ({ report, warning }) =>
            warning ||
            (report &&
              (report.check.length ||
                licenceNote(report.licence, wizard.license))),
        )
      ) {
        nextStep();
        return;
      }
      log.clear();
      await tick();
      reports?.scrollIntoView({ block: "start" });
      reports?.focus({ preventScroll: true });
    } catch (err) {
      console.error("Upload step failed:", (err as Error).message);
      if (err instanceof EncodingsRefused) {
        lastRefused = err.files;
        log.clear();
      } else {
        failure = {
          text: `Could not read the upload: ${(err as Error).message}`,
          upload: key,
        };
        log.fail();
      }
      busy = false;
    }
  }
</script>

<!-- The acknowledgement gating Continue sits on the buttons' row. -->
{#snippet acknowledgement()}
  <label class="ack">
    <input type="checkbox" bind:checked={wizard.copyrightAccepted} />
    <span>{COPYRIGHT_ACKNOWLEDGEMENT.text}</span>
  </label>
{/snippet}

<WizardCard
  step="upload"
  heading="Add your source"
  intro="{wizardLayout.dropZone
    ? 'Drop files here'
    : 'Add files'}, or enter the address of a IIIF manifest. You choose the pages in the next step."
  status={railStatus}
  onBack={previousStep}
  backDisabled={busy}
  onNext={continueToNextStep}
  nextLabel={continueLabel}
  nextIcon={busy ? null : "arrow-right"}
  nextDisabled={busy || blocked !== undefined}
  nextReason={busy ? undefined : blocked}
  footnote={hasUpload ? acknowledgement : undefined}
>
  {#if reported.length}
    <div class="reports" tabindex="-1" bind:this={reports}>
      <EncodingReports encodings={reported} license={wizard.license} />
    </div>
  {/if}

  <!-- What the upload takes, until a file is there. -->
  {#if !wizard.files.length}
    <div class="accepts">
      <div>
        <p class="note small">
          <b>Pages</b> — required. JPG, PNG, PDF or a IIIF manifest.
        </p>
        <ul class="note small">
          <li>The pages of one source: one print or one manuscript.</li>
          <li>A score. Parts are not supported yet.</li>
          <li>One page per image.</li>
        </ul>
      </div>
      <div>
        <p class="note small"><b>Encodings</b> — optional. MEI or MusicXML.</p>
        <ul class="note small">
          <li>One file per piece.</li>
          <li>
            A score of the same piece as on the pages. Parts are not supported
            yet.
          </li>
          <li>
            The encoding is a draft. Where it differs from the pages, the pages
            decide.
          </li>
        </ul>
      </div>
    </div>
  {/if}

  <!-- The material stays as it is while it is read. -->
  <FileDropzone bind:files={wizard.files} disabled={busy} />

  <div class="divider" aria-hidden="true">
    <span class="grouplabel">or from a IIIF server</span>
  </div>

  <label class="field manifest">
    Address of a IIIF manifest
    <input
      class="input"
      bind:this={manifestField}
      bind:value={wizard.iiifManifestUrl}
      placeholder="https://…/manifest.json"
      type="url"
      readonly={busy}
      aria-invalid={manifestError !== null}
    />
    {#if manifestError}
      <span class="hint hint-err" role="alert">
        <Icon name="warning" size={12} />
        {manifestError}
      </span>
    {/if}
    <span class="hint">
      Its page images are copied into the campaign, so it keeps working if the
      source server does not.
    </span>
  </label>

  {#snippet pinned()}
    {#if error}
      <Notice tone="err" {...splitMessage(error)} />
    {/if}
    {#if refused.length}
      <Notice
        tone="err"
        title={refused.length === 1
          ? "An encoding cannot be used"
          : `${refused.length} encodings cannot be used`}
      >
        {#each refused as { name, reason }, i (i)}
          <span><b>{name}</b>: {reason}</span>
        {/each}
        <span>Repair the file and add it again, or remove it.</span>
      </Notice>
    {/if}
    {#if converted.length}
      <Notice
        tone="warn"
        title={converted.length === 1
          ? "An encoding was converted"
          : `${converted.length} encodings were converted`}
      >
        {#each converted as { name, warning }, i (i)}
          <span><b>{name}</b>: {warning}</span>
        {/each}
        <span>
          {converted.length === 1
            ? "Continue to use the converted file, or remove it."
            : "Continue to use the converted files, or remove them."}
        </span>
      </Notice>
    {/if}
    <ProgressSteps {log} />
  {/snippet}
</WizardCard>

<style>
  .reports {
    margin-top: 16px;
    scroll-margin-top: 16px;
  }
  .reports:focus {
    outline: none;
  }
  /* Which files the upload takes: two compact lists above the drop zone. */
  .accepts {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 16px;
    line-height: 1.45;
  }
  .accepts b {
    font-weight: 600;
    color: var(--ink-soft);
  }
  .accepts ul {
    margin-top: 2px;
    padding-left: 18px;
  }
  .divider {
    display: flex;
    align-items: center;
    gap: 14px;
    margin-top: 22px;
  }
  .divider::before,
  .divider::after {
    content: "";
    flex: 1;
    height: 1px;
    background: var(--line);
  }
  .manifest {
    margin-top: 14px;
  }
  .ack {
    display: flex;
    align-items: flex-start;
    align-self: center;
    gap: 9px;
    min-width: 0;
    margin-right: auto;
    font-size: 12.5px;
    font-weight: 400;
    line-height: 1.5;
    color: var(--ink-soft);
    cursor: pointer;
  }
  .ack input {
    margin-top: 2px;
  }
</style>
