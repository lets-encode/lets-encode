<!--
  Metadata editor with three views over one value: a short form (the fields a
  campaign needs at minimum), a detailed form (the rest of what the source
  header models), and the generated <meiHead> itself.

  The form is the source of truth. Switching to the XML view generates the
  header from the fields; edits there are parsed back into the fields as they
  are typed, whenever the text is a well-formed <meiHead>, and anything the
  form does not model is preserved (see source-metadata.ts). While it is not,
  `xmlValid` is false and the other views cannot be opened. That avoids
  promising a loss-free round trip for arbitrary XML while still letting an
  expert add markup the form lacks.

  With `externalEditor`, the XML view does not render an editor here: the
  parent binds `view` and `xml` and shows the editor in the material pane,
  while this component keeps a live read-back of what the form understands.
-->
<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import {
    buildSourceHead,
    parseSourceHead,
    type SourceMetadata,
  } from "$lib/source-metadata.ts";
  import Icon from "./Icon.svelte";
  import Notice from "./Notice.svelte";
  import XmlEditor from "./XmlEditor.svelte";

  type View = "short" | "long" | "xml";
  type InheritedField =
    | "title"
    | "composer"
    | "instrumentation"
    | "compositionDate";

  let {
    meta = $bindable(),
    view = $bindable("short"),
    xml = $bindable(""),
    xmlValid = $bindable(true),
    externalEditor = false,
    heading,
    subhead,
    variant = "source",
    inherited,
  }: {
    meta: SourceMetadata;
    view?: View;
    xml?: string;
    /** Whether the XML view holds a well-formed <meiHead>; true in the other views. */
    xmlValid?: boolean;
    /** The parent shows the XML editor elsewhere and binds `view` and `xml`. */
    externalEditor?: boolean;
    /** Rendered on the switcher's row, left of the pills. */
    heading?: Snippet;
    /** Rendered on its own row directly below the switcher's row. */
    subhead?: Snippet;
    /**
     * What the form describes. A piece owns its people and note; publication
     * and physical details describe the source, so its variant leaves them out.
     */
    variant?: "source" | "piece";
    /** For a piece: the values its empty fields take from the source. */
    inherited?: Pick<SourceMetadata, InheritedField>;
  } = $props();
  const inherits = $derived(
    !!inherited && Object.values(inherited).some((value) => value.trim()),
  );

  // The metadata object the XML text was generated from: edits in the XML
  // view are written into it, so a pending edit cannot reach another object
  // bound to `meta` later.
  let xmlFor: SourceMetadata | null = null;
  let generated = "";
  function generate() {
    xmlFor = meta;
    xml = generated = buildSourceHead(meta);
  }

  function show(next: View) {
    if (next === view || !xmlValid) return;
    if (next === "xml") generate();
    view = next;
  }

  // Another object bound while the XML view is open (another piece, or the
  // fields replaced by a copy) gets its own header in the editor.
  $effect(() => {
    if (view === "xml" && meta !== xmlFor) untrack(generate);
  });

  // Edits in the XML view are adopted as they are typed, when well-formed.
  $effect(() => {
    if (view !== "xml") {
      xmlValid = true;
      return;
    }
    const current = xml;
    if (current === generated) {
      xmlValid = true;
      return;
    }
    const doc = new DOMParser().parseFromString(current, "application/xml");
    xmlValid =
      doc.querySelector("parsererror") === null &&
      doc.documentElement.localName === "meiHead";
    if (xmlValid && xmlFor) Object.assign(xmlFor, parseSourceHead(current));
  });

  // Suggestions for the type of score; any other value can be typed.
  const scoreTypeList = "score-types";
  const SCORE_TYPES = [
    "Full score",
    "Vocal score",
    "Playing score",
    "Rehearsal score",
  ];

  function addContributor() {
    meta.contributors = [...meta.contributors, { name: "", role: "" }];
  }

  function removeContributor(index: number) {
    meta.contributors = meta.contributors.filter((_, i) => i !== index);
  }

  // The read-back panel next to an external editor: what the form understands
  // of the XML as it is written, on a debounce so parsing is not per keystroke.
  let readBack = $state<SourceMetadata | null>(null);
  $effect(() => {
    if (!externalEditor || view !== "xml") {
      readBack = null;
      return;
    }
    const current = xml;
    const timer = setTimeout(() => (readBack = parseSourceHead(current)), 300);
    return () => clearTimeout(timer);
  });

  /** What the parsed header keeps as written: element names and comments. */
  const keptAsWritten = $derived.by(() => {
    const extra = readBack?.extraHeadXml ?? "";
    if (!extra.trim()) return "";
    const comments = (extra.match(/<!--/g) ?? []).length;
    const names = [
      ...new Set(
        [
          ...extra
            .replace(/<!--[\s\S]*?-->/g, "")
            .matchAll(/<([a-zA-Z][\w:.-]*)/g),
        ].map((m) => m[1]),
      ),
    ];
    const parts = [];
    if (names.length) parts.push(names.slice(0, 3).join(", "));
    if (comments) parts.push(`${comments} comment${comments === 1 ? "" : "s"}`);
    return parts.join(" · ");
  });
</script>

<!-- A field whose value, left empty, is the source's: that value stands in it
     in grey, said to be from there. -->
{#snippet inheritable(
  key: InheritedField,
  label: string,
  example: string,
  size = "",
)}
  {@const from = inherited?.[key]?.trim()}
  <label class="field metafield {size}">
    {label}
    <input
      class="input"
      class:from
      bind:value={meta[key]}
      placeholder={from ? `${from} (from the source)` : example}
      title={from
        ? `${from}: from the source, used unless you enter a value.`
        : undefined}
    />
  </label>
{/snippet}

{#if variant === "source"}
  <datalist id={scoreTypeList}>
    {#each SCORE_TYPES as type (type)}
      <option value={type}></option>
    {/each}
  </datalist>
{/if}

<div class="metaform">
  {#if heading}
    <div class="views-row">{@render heading()}</div>
  {/if}
  {#if subhead}{@render subhead()}{/if}
  <div class="seg views" role="group" aria-label="Metadata detail">
    {#each [["short", "Short"], ["long", "Detailed"], ["xml", "XML"]] as const as [id, label] (id)}
      <button
        type="button"
        aria-pressed={view === id}
        class:on={view === id}
        disabled={!xmlValid && id !== "xml"}
        title={!xmlValid && id !== "xml"
          ? "The XML is not a well-formed meiHead. Correct it to leave the XML view."
          : undefined}
        onclick={() => show(id)}
      >
        {label}
      </button>
    {/each}
  </div>

  {#if view === "xml"}
    {#if externalEditor}
      <p class="hint xml-note">
        Edit the XML in the other pane. The form's fields follow your changes;
        other markup is not written into the scores.
      </p>
      {#if readBack}
        <div class="read-back">
          <div class="grouplabel read-back-head">Read from the XML</div>
          <div class="read-back-rows">
            <div class="row">
              <span class="key">Title</span><span class="val"
                >{readBack.title}</span
              >
            </div>
            <div class="row">
              <span class="key">Composer</span><span class="val"
                >{readBack.composer}</span
              >
            </div>
            <div class="row">
              <span class="key">Publisher</span>
              <span class="val"
                >{[readBack.publisher, readBack.pubPlace]
                  .filter(Boolean)
                  .join(", ")}</span
              >
            </div>
            <div class="row">
              <span class="key">Year</span><span class="val"
                >{readBack.date}</span
              >
            </div>
            {#if keptAsWritten}
              <div class="row">
                <span class="key">Not written into the scores</span><span
                  class="val">{keptAsWritten}</span
                >
              </div>
            {/if}
          </div>
        </div>
      {/if}
    {:else}
      <p class="hint xml-note">
        The form's fields follow your changes; other markup is not written into
        the scores.
      </p>
      <XmlEditor bind:value={xml} />
      {#if !xmlValid}
        <Notice
          tone="err"
          title="Not a well-formed meiHead"
          detail="The fields keep the last well-formed version."
        />
      {/if}
    {/if}
  {:else}
    {#if inherits}
      <p class="hint">
        The values from the source apply unless you enter others.
      </p>
    {/if}
    <div class="fields">
      {@render inheritable(
        "title",
        "Title",
        variant === "piece"
          ? "Title of the piece, as printed"
          : "Title as printed on the source",
      )}
      {#if view === "short"}
        {@render inheritable("composer", "Composer", "e.g. L. van Beethoven")}
        <label class="field metafield">
          Lyricist
          <input
            class="input"
            bind:value={meta.lyricist}
            placeholder="e.g. J. W. von Goethe"
          />
        </label>
        <label class="field metafield">
          Editor
          <input
            class="input"
            bind:value={meta.editor}
            placeholder="e.g. C. Czerny"
          />
        </label>
        <div class="pair">
          {@render inheritable(
            "instrumentation",
            "Instrumentation",
            "e.g. voice, piano",
            "grow",
          )}
          {@render inheritable(
            "compositionDate",
            "Year of composition",
            "e.g. 1815",
            "year",
          )}
        </div>
        {#if variant === "source"}
          <label class="field metafield">
            Type of score
            <input
              class="input"
              list={scoreTypeList}
              bind:value={meta.scoreType}
              placeholder="e.g. Vocal score"
            />
          </label>
          <div class="pair">
            <label class="field metafield grow">
              Publisher
              <input
                class="input"
                bind:value={meta.publisher}
                placeholder="e.g. Breitkopf &amp; Härtel"
              />
            </label>
            <label class="field metafield grow">
              Place of publication
              <input
                class="input"
                bind:value={meta.pubPlace}
                placeholder="e.g. Leipzig"
              />
            </label>
            <label class="field metafield year">
              Year
              <input
                class="input"
                bind:value={meta.date}
                placeholder="e.g. 1802"
              />
            </label>
          </div>
        {/if}
      {:else}
        {@render inheritable("composer", "Composer", "e.g. L. van Beethoven")}
        <label class="field metafield">
          Lyricist
          <input
            class="input"
            bind:value={meta.lyricist}
            placeholder="e.g. J. W. von Goethe"
          />
        </label>
        <label class="field metafield">
          Editor
          <input
            class="input"
            bind:value={meta.editor}
            placeholder="e.g. C. Czerny"
          />
        </label>
        <div class="row">
          {@render inheritable(
            "instrumentation",
            "Instrumentation",
            "e.g. voice, piano",
            "grow",
          )}
          {@render inheritable(
            "compositionDate",
            "Year of composition",
            "e.g. 1815",
            "year",
          )}
        </div>
        {#if variant === "source"}
          <label class="field metafield">
            Type of score
            <input
              class="input"
              list={scoreTypeList}
              bind:value={meta.scoreType}
              placeholder="e.g. Vocal score"
            />
          </label>
          <div class="row">
            <label class="field metafield grow">
              Publisher
              <input
                class="input"
                bind:value={meta.publisher}
                placeholder="e.g. Breitkopf &amp; Härtel"
              />
            </label>
            <label class="field metafield grow">
              Place of publication
              <input
                class="input"
                bind:value={meta.pubPlace}
                placeholder="e.g. Leipzig"
              />
            </label>
            <label class="field metafield year">
              Year
              <input
                class="input"
                bind:value={meta.date}
                placeholder="e.g. 1802"
              />
            </label>
          </div>
          <div class="row">
            <label class="field metafield grow">
              Edition
              <input
                class="input"
                bind:value={meta.edition}
                placeholder="e.g. 2nd revised edition"
              />
            </label>
            <label class="field metafield year">
              Year of edition
              <input
                class="input"
                bind:value={meta.editionDate}
                placeholder="e.g. 1854"
              />
            </label>
            <label class="field metafield grow">
              Extent
              <input
                class="input"
                bind:value={meta.extent}
                placeholder="e.g. 48 pages"
              />
            </label>
          </div>
          <div class="row">
            <label class="field metafield grow">
              Holding institution
              <input
                class="input"
                bind:value={meta.repository}
                placeholder="e.g. Austrian National Library"
              />
            </label>
            <label class="field metafield grow">
              Shelfmark
              <input
                class="input"
                bind:value={meta.shelfmark}
                placeholder="e.g. Mus.Hs.16481"
              />
            </label>
          </div>
        {/if}
        <fieldset>
          <legend>Other contributors</legend>
          {#each meta.contributors as contributor, i (i)}
            <div class="contributor">
              <input
                class="input"
                bind:value={contributor.name}
                placeholder="Name"
                aria-label="Contributor name"
              />
              <input
                class="input"
                bind:value={contributor.role}
                placeholder="Role, e.g. arranger"
                aria-label="Contributor role"
              />
              <button
                type="button"
                class="btn btn-icon btn-small btn-danger"
                onclick={() => removeContributor(i)}
                aria-label="Remove this contributor"
                title="Remove this contributor"><Icon name="trash" /></button
              >
            </div>
          {/each}
          <button type="button" class="btn" onclick={addContributor}
            ><Icon name="plus" />Add contributor</button
          >
        </fieldset>

        <div class="row">
          <label class="field metafield grow">
            {variant === "piece"
              ? "Note about the piece"
              : "Note about the source"}
            <textarea class="input" bind:value={meta.note} rows="3"></textarea>
          </label>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  /* Sizing container for the field rows below: the detailed view pairs fields
     per row once the form is wide enough. */
  .metaform {
    container-type: inline-size;
  }
  .views-row {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 16px;
  }
  /* The view switch sits directly above the fields it switches. */
  .views {
    margin-top: 14px;
  }
  .fields {
    display: grid;
    grid-template-columns: 1fr;
  }
  .metafield {
    margin-top: 14px;
  }
  .input.from::placeholder {
    color: var(--ink-soft);
    opacity: 1;
    text-overflow: ellipsis;
  }
  /* Fields in a row line up at their inputs when a label wraps. A field
     narrower than 160px moves to the next line, so a placeholder is not cut. */
  .pair {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    column-gap: 12px;
  }
  .pair .grow {
    flex: 1 1 160px;
    min-width: 0;
  }
  .pair .year {
    flex: none;
    width: 110px;
  }
  /* Detailed-view rows: stacked by default, side by side once the form is wide
     enough for pairs (a work card of roughly 560px and up). */
  .row {
    display: flex;
    flex-direction: column;
  }
  @container (min-width: 500px) {
    .row {
      flex-direction: row;
      align-items: flex-end;
      gap: 12px;
    }
    .row .grow {
      flex: 1;
      min-width: 0;
    }
    .row .year {
      flex: none;
      width: 110px;
    }
  }
  .metaform > :global(.notice) {
    margin-top: 10px;
  }
  .xml-note {
    margin: 14px 0 0;
    font-size: 12px;
    line-height: 1.5;
  }
  .read-back {
    margin-top: 16px;
    border: 1px solid var(--line);
    border-radius: 8px;
    overflow: hidden;
  }
  .read-back-head {
    padding: 8px 12px;
    background: var(--bg-alt);
    border-bottom: 1px solid var(--line);
  }
  .read-back-rows {
    display: grid;
    font-size: 12.5px;
  }
  .read-back .row {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 12px;
  }
  .read-back .row:not(:last-child) {
    border-bottom: 1px solid color-mix(in srgb, var(--line) 55%, transparent);
  }
  .key {
    color: var(--ink-faint);
    white-space: nowrap;
  }
  .val {
    text-align: right;
    overflow-wrap: anywhere;
  }
  fieldset {
    margin: 14px 0 0;
    padding: 12px 14px 14px;
    border: 1px solid var(--line);
    border-radius: 8px;
  }
  legend {
    padding: 0 6px;
    font-size: 12px;
    font-weight: 600;
  }
  .contributor {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
  }
  .contributor input {
    margin-top: 0;
  }
  .contributor button {
    flex: none;
  }
</style>
