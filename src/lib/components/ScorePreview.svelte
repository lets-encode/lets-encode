<!--
  The score viewer: one MEI shown as its facsimile pages, as the encoding
  rendered by Verovio, or both side by side, as scrolling rows of one or two
  pages with zoom shared by the panes. The pane choice is a per-browser preference (see
  preview-pane.ts), so it carries from one preview to the next.

  The caller passes the score's text and the addresses of its page images,
  and can pass measures to mark in red, which puts a box on them in
  both panes, measures to show with a lock, and the measures a task covers, which leaves the others
  veiled; new text for the same score keeps the view where it is.
-->
<script lang="ts">
  import type { MeasureAnchor, UnitScore } from "$lib/editor-units.ts";
  import Icon from "$lib/components/Icon.svelte";
  import Notice from "$lib/components/Notice.svelte";
  import { tick, untrack } from "svelte";
  import { parseFacsimileMei } from "$lib/mei-facsimile.ts";
  import { startTags, xmlUnescape } from "$lib/mei-xml.ts";
  import type { MeasureBox } from "$lib/mei-facsimile.ts";
  import { buildSpreads, shownPagesLabel } from "$lib/page-spreads.ts";
  import {
    applyAnchor,
    pagingRow,
    readAnchor,
    rowView,
    scrollToRow,
  } from "$lib/page-scroll.ts";
  import {
    getVerovio,
    loadedVerovio,
    renderPage,
  } from "$lib/verovio-render.ts";
  import { A4_ASPECT, loadScore } from "$lib/score-pages.ts";
  import { optimizes } from "$lib/empty-staves.ts";
  import { readPreviewPane, writePreviewPane } from "$lib/preview-pane.ts";
  import { measuresNamed } from "$lib/measure-marks.ts";
  import EditorHelp from "$lib/components/EditorHelp.svelte";
  import MeasureLocks from "$lib/components/MeasureLocks.svelte";
  import MeasureMarks from "$lib/components/zones/MeasureMarks.svelte";
  import type { HelpGroup } from "$lib/zones/editor-help.ts";
  import {
    labelWidth,
    zoneLabelFont,
    zoomDamp,
  } from "$lib/zones/measure-label.ts";
  import PageNav from "$lib/components/PageNav.svelte";
  import RenderedPage from "$lib/components/RenderedPage.svelte";
  import ViewerToolbar from "$lib/components/ViewerToolbar.svelte";
  import PageSpreadControls from "$lib/components/PageSpreadControls.svelte";
  import ZoomLevel, { ZOOM_MAX, ZOOM_MIN } from "./ZoomLevel.svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { atViewButton } from "$lib/view-menu.ts";
  import { zoomGestures } from "$lib/zoom-gestures.ts";
  import type { PreviewPane } from "$lib/preview-pane.ts";

  let {
    score,
    loadError = null,
    startPage = 0,
    anchor = null,
    selectMarked = false,
    anchored = [],
    focus = null,
    initialPane = null,
    initialZones = true,
    onmeasureselect,
    onunmark,
    onpagesshown,
    onfailed,
    renewPages,
    history = null,
    help = null,
  }: {
    /** The score to show; null while the caller is still reading it. */
    score: UnitScore | null;
    /** Why the caller could not read the score; shown in place of it. */
    loadError?: string | null;
    /** The page the preview opens at, 0-based. */
    startPage?: number;
    /**
     * The measures marked in red in both panes: those a comment names, or
     * positions among the score's measures (0-based).
     */
    anchor?: MeasureAnchor | number[] | null;
    /** Selects the first measure a comment's `anchor` names, each time another
        one is given. */
    selectMarked?: boolean;
    /** The measures with a lock in both panes, as positions like `anchor`'s. */
    anchored?: number[];
    /**
     * The xml:ids of the measures a task covers: every other measure is
     * veiled in both panes and cannot be selected. Null veils none.
     */
    focus?: string[] | null;
    /** The pane the preview opens with; null uses the stored per-browser choice. */
    initialPane?: PreviewPane | null;
    /** Whether the measure-zone overlay starts visible. */
    initialZones?: boolean;
    /**
     * Reports the selected measure's label and its position among the
     * score's measures (0-based; null when not known); both null when
     * deselected.
     */
    onmeasureselect?: (label: string | null, index: number | null) => void;
    /** Takes the mark of `anchor` away: Escape, once no measure is selected. */
    onunmark?: () => void;
    /** Reports the pages in view (0-based) whenever they change. */
    onpagesshown?: (pages: number[]) => void;
    /** Reports whether the score cannot be shown. */
    onfailed?: (failed: boolean) => void;
    /** Asks for new addresses of the page images, as `score.pages`, once one
        failed to load; null when there are none. */
    renewPages?: () => Promise<string[] | null>;
    /** Undo and redo of what the caller edits, in the toolbar. */
    history?: {
      canUndo: boolean;
      canRedo: boolean;
      undo: () => void;
      redo: () => void;
    } | null;
    /** The help behind the toolbar's ? button; without it there is none. */
    help?: HelpGroup[] | null;
  } = $props();

  type PreviewZone = { box: MeasureBox; label: string };
  /** One facsimile page in the preview: image plus its measure zones. */
  type PreviewPage = {
    url: string;
    w: number;
    h: number;
    zones: PreviewZone[];
  };
  // Facsimile image addresses that failed to load.
  let failedFacs = $state<Record<string, true>>({});
  // An address can have run out: new ones are asked for before the image
  // counts as failed.
  async function imageFailed(url: string) {
    const key = preview?.key;
    const urls = await renewPages?.().catch(() => null);
    failedFacs[url] = true;
    if (urls && preview?.facs && preview.key === key)
      preview = {
        ...preview,
        facs: preview.facs.map((pg, i) => ({ ...pg, url: urls[i] || pg.url })),
      };
  }
  let preview = $state<{
    /** The name of the score this state belongs to. */
    key: string;
    loading: boolean;
    error?: string;
    /** The facsimile pages, when the score references any. */
    facs?: PreviewPage[];
    /** Verovio page count; 0 = nothing to render yet. */
    pageCount: number;
    /** A rendered encoding page's height over its width. */
    encAspect: number;
    /** Rendered encoding pages, filled lazily as they near the view (1-based). */
    svgs: Record<number, string>;
    /** The xml:ids of the score's measures in document order; '' for none. */
    measureIds?: string[];
    /** Their labels (@n), as `measureIds`. */
    measureLabels?: string[];
  } | null>(null);

  // Display state: which panes show, the rows of one or two pages and the zoom
  // shared by them, and the zone overlay toggle.
  // svelte-ignore state_referenced_locally -- an initial value by contract
  let pvPane = $state<PreviewPane>(initialPane ?? readPreviewPane());
  let pvView = $state<"single" | "double">("single");
  let pvFirstOnRight = $state(true);
  let pvZoom = $state(1);
  // svelte-ignore state_referenced_locally -- an initial value by contract
  let showZones = $state(initialZones);
  // Whether the systems show their staves without notes; null follows the
  // score, which hides them where it is marked so (@optimize).
  let emptyStaves = $state<boolean | null>(null);
  const showEmptyStaves = $derived(
    emptyStaves ?? !(score && optimizes(score.document)),
  );

  // Scores without a facsimile only have the render to show.
  const pane = $derived(preview?.facs?.length ? pvPane : "enc");
  const facsVisible = $derived(pane === "facs" || pane === "both");
  const encVisible = $derived(pane === "enc" || pane === "both");
  // The panes that have pages to show.
  const showFacs = $derived(facsVisible && !!preview?.facs?.length);
  const showEnc = $derived(encVisible && (preview?.pageCount ?? 0) > 0);

  function setPane(choice: PreviewPane) {
    pvPane = choice;
    writePreviewPane(choice);
  }

  const PV_ZOOM_MIN = ZOOM_MIN / 100;
  const PV_ZOOM_MAX = ZOOM_MAX / 100;
  /** Below this preview width the toolbar keeps only the panes and the page
      navigation (the narrow rule in the styles). */
  const PV_NARROW = 560;
  /** Below this preview width the view options fold into the ⋯ menu; the
      caller's undo and redo and the help need further room. */
  const PV_FOLD = 700;
  const foldW = $derived(PV_FOLD + (history ? 90 : 0) + (help ? 50 : 0));
  // The fit in force, if any: it keeps the zoom at the fit as the pane
  // resizes or the view changes, until the slider is moved.
  let pvFit = $state<"width" | "page" | null>("page");

  const pvPageTotal = $derived(
    preview ? Math.max(preview.facs?.length ?? 0, preview.pageCount) : 0,
  );
  // A narrow preview (a phone) shows one page per row and hides the
  // page-count switch; the chosen view returns when it widens.
  let pvW = $state(0);
  const pvNarrow = $derived(pvW > 0 && pvW < PV_NARROW);
  const pvFolded = $derived(!pvNarrow && pvW > 0 && pvW < foldW);
  // On a phone the menu holds the caller's undo, redo and help too.
  const pvPhoneMenu = $derived(pvNarrow && !!(history || help));
  const pvMenu = $derived(pvFolded || pvPhoneMenu);
  const uid = $props.id();
  let viewOpen = $state(false);
  let helpOpen = $state(false);
  const coarse = new MediaQuery("(pointer: coarse)", false);
  const pvShownView = $derived(pvNarrow ? "single" : pvView);
  const pvSpreads = $derived(
    buildSpreads(pvPageTotal, pvShownView, pvFirstOnRight),
  );
  // The scroll area's inner size, for the whole-page fit. Both panes share it.
  let pvScrollW = $state(0);
  let pvScrollH = $state(0);
  // The zoom at which every page fits the pane top to bottom: bounded by the
  // tallest page, capped at 1 (the width fit).
  const pvFitPage = $derived.by(() => {
    if (!preview || !pvScrollW || !pvScrollH) return 1;
    // Each page's aspect, with the height it needs beyond the sheet: the
    // caption above it and the border.
    const needs: { aspect: number; extra: number }[] = [];
    if (showFacs)
      for (const pg of preview.facs ?? [])
        needs.push({ aspect: pg.h / pg.w, extra: 22 });
    if (showEnc) needs.push({ aspect: preview.encAspect, extra: 22 });
    if (!needs.length) return 1;
    // A row holds each shown pane's pages, 10px between the panes and 14px
    // between a pane's pages.
    const halves = showFacs && showEnc ? 2 : 1;
    const perHalf = pvShownView === "double" ? 2 : 1;
    const halfW = (pvScrollW - 10 * (halves - 1)) / halves;
    const colW = (halfW - 14 * (perHalf - 1)) / perHalf;
    const z = Math.min(
      ...needs.map((n) => (pvScrollH - n.extra) / (colW * n.aspect)),
    );
    return Math.min(1, Math.max(PV_ZOOM_MIN, Math.floor(z * 1000) / 1000));
  });
  // A narrow preview has no whole-page fit: it opens at the page width.
  $effect(() => {
    if (pvNarrow && pvFit === "page") pvFit = "width";
  });
  $effect(() => {
    if (pvFit === "width") pvZoom = 1;
    else if (pvFit === "page") pvZoom = pvFitPage;
  });

  // One scroll area holds both panes, as rows of one spread each.
  let pvScroller = $state<HTMLElement | null>(null);
  let pvRowEls = $state<HTMLElement[]>([]);
  // What the scroll area shows, read from its scroll position.
  let pvRow = $state(0);
  let pvShownRows = $state<number[]>([]);
  let pvNearPages = $state<number[]>([]);
  let pvAtTop = $state(true);
  let pvAtEnd = $state(true);
  // The position the scroll area returns to when its rows change size, kept
  // by page so it survives the rows being re-sliced.
  let pvAnchor: { page: number; frac: number; x?: number } = {
    page: 0,
    frac: 0,
  };
  const pvLabel = $derived(
    shownPagesLabel(
      pvSpreads,
      pvShownRows.length ? pvShownRows : [pvRow],
      pvPageTotal,
    ),
  );

  $effect(() => {
    const failed = !!preview?.error;
    untrack(() => onfailed?.(failed));
  });
  $effect(() => {
    if (!preview || preview.loading || preview.error) return;
    const pages = pvShownRows.flatMap((r) => pvSpreads[r]?.pages ?? []);
    untrack(() => onpagesshown?.(pages));
  });

  const pvRows = () => pvRowEls.slice(0, pvSpreads.length);
  function pvScrolled() {
    if (!pvScroller) return;
    const v = rowView(pvScroller, pvRows());
    pvRow = v.current;
    pvShownRows = v.shown;
    pvAtTop = v.atTop;
    pvAtEnd = v.atEnd;
    const near = v.near.flatMap((r) => pvSpreads[r]?.pages ?? []);
    if (near.join() !== pvNearPages.join()) {
      pvNearPages = near;
      renderNear();
    }
    const a = readAnchor(pvScroller, pvRows());
    if (a)
      pvAnchor = {
        page: pvSpreads[a.row]?.pages[0] ?? 0,
        frac: a.frac,
        x: a.x,
      };
  }
  // Zoom, the view and the pane size move every row; once the rows are laid
  // out anew, the scroll area returns to the remembered position.
  $effect(() => {
    void [pvZoom, pvSpreads, pvScrollW, pvScrollH, pane];
    tick().then(() => {
      const row = pvSpreads.findIndex((s) => s.pages.includes(pvAnchor.page));
      if (!pvScroller || row < 0) return;
      applyAnchor(pvScroller, pvRows(), { ...pvAnchor, row });
      pvScrolled();
    });
  });

  // The selected measure, linking the panes: clicking a zone on the facsimile
  // or a measure on the rendered encoding puts a box on it in both. Zone labels
  // and Verovio's data-n both carry the measure's number (@n), so the label is
  // the shared key. Labels restart in each movement; `selectedAt`, the
  // measure's position, tells measures of equal label apart. A facsimile
  // score's zones and measures are in the same order.
  let selected = $state<string | null>(null);
  let selectedAt = $state<number | null>(null);
  function selectMeasure(label: string | null, at: number | null = null) {
    if (label !== null && !selectable(at)) return;
    const off = label === null || (selected === label && selectedAt === at);
    selected = off ? null : label;
    selectedAt = off ? null : at;
    onmeasureselect?.(selected, selectedAt);
    if (selected) {
      const p = pageOfMeasure(selected, selectedAt);
      const shown = pvShownRows.some((r) => pvSpreads[r]?.pages.includes(p));
      if (p >= 0 && !shown) showPage(p);
    }
  }
  // A click on the rendered encoding, resolved to the measure it landed in.
  // SVG only hit-tests painted strokes, so a click between the staff lines
  // reaches no measure element — those fall back to the measures' bounding
  // boxes, making the whole measure rectangle the hit area.
  function encClick(e: MouseEvent) {
    let hit = (e.target as Element).closest?.("g.measure[data-n]");
    if (!hit) {
      for (const g of (e.currentTarget as Element).querySelectorAll(
        "g.measure[data-n]",
      )) {
        const r = g.getBoundingClientRect();
        if (
          e.clientX >= r.left &&
          e.clientX <= r.right &&
          e.clientY >= r.top &&
          e.clientY <= r.bottom
        ) {
          hit = g;
          break;
        }
      }
    }
    if (!hit) return;
    // Verovio writes each measure's xml:id as its id.
    const at = hit.id ? (preview?.measureIds?.indexOf(hit.id) ?? -1) : -1;
    selectMeasure(hit.getAttribute("data-n"), at < 0 ? null : at);
  }

  // The positions of the measures marked in red.
  const flagged = $derived.by((): Set<number> => {
    if (!anchor) return new Set();
    if (Array.isArray(anchor)) return new Set(anchor);
    const start = zoneStart[anchor.page - 1];
    return new Set(
      measuresNamed(
        measureOrder.length ? measureOrder : (preview?.measureLabels ?? []),
        anchor,
        start === undefined
          ? null
          : [start, zoneStart[anchor.page] ?? measureOrder.length],
      ),
    );
  });
  // The anchor whose first measure was selected.
  let selectedFor: MeasureAnchor | null = null;
  $effect(() => {
    if (!selectMarked || !preview || preview.loading) return;
    const named = anchor && !Array.isArray(anchor) ? anchor : null;
    if (named === selectedFor) return;
    selectedFor = named;
    const at = Math.min(...flagged);
    if (!named || !Number.isFinite(at)) return;
    untrack(() => {
      if (selectedAt !== at)
        selectMeasure(
          measureOrder[at] ?? preview?.measureLabels?.[at] ?? null,
          at,
        );
    });
  });
  const flaggedIds = $derived(
    new Set([...flagged].map((i) => preview?.measureIds?.[i])),
  );
  const lockedAt = $derived(new Set(anchored));
  const lockedIds = $derived(
    new Set(anchored.map((i) => preview?.measureIds?.[i] ?? "")),
  );
  // Each facsimile page's width on the screen, for the size of its labels.
  let pvPageW = $state<number[]>([]);
  const fontOn = (p: number, pg: PreviewPage, { box, label }: PreviewZone) =>
    zoneLabelFont(
      { shownW: pvPageW[p] ?? 0, pageW: pg.w, damp: zoomDamp(pvZoom) },
      box,
      label.length,
    );
  // The lock of zone `zi` on page `p` stands right of the zone's label
  // (MeasureMarks).
  const locksOn = (p: number, pg: PreviewPage) =>
    pg.zones.flatMap((zone, zi) => {
      if (!lockedAt.has(zoneStart[p] + zi)) return [];
      const fs = fontOn(p, pg, zone);
      const { box, label } = zone;
      return [
        {
          key: zi,
          x: ((box.ulx + fs * 0.7 + labelWidth(label.length, fs)) / pg.w) * 100,
          y: ((box.uly + fs * 1.375) / pg.h) * 100,
        },
      ];
    });
  // The mark of a measure on a rendered page: Verovio writes each measure's
  // number as data-n and its xml:id as its id. The selection wins over the red
  // mark where both are on one measure.
  function markOf(id: string, label: string): "sel" | "flagged" | null {
    const selId =
      selectedAt === null ? "" : (preview?.measureIds?.[selectedAt] ?? "");
    if (selected !== null && (selId ? id === selId : label === selected))
      return "sel";
    return flaggedIds.has(id) ? "flagged" : null;
  }
  const focused = $derived(focus ? new Set(focus) : null);
  // Whether the measure at position `at` can be selected: with measures
  // veiled, only one of those the task covers.
  const selectable = (at: number | null): boolean =>
    !focused || (at !== null && focused.has(preview?.measureIds?.[at] ?? ""));
  // Whether the zone at position `zi` of page `p` lies outside the measures
  // the task covers; zones and measures are in the same order.
  const zoneVeiled = (p: number, zi: number): boolean =>
    !!focused && !focused.has(preview?.measureIds?.[zoneStart[p] + zi] ?? "");
  // Fade the measures outside the task on a rendered encoding page.
  function veilSvg(svg: string): string {
    const shown = focused;
    if (!svg || !shown) return svg;
    try {
      const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
      // A failed parse yields a parsererror document, not an exception — the
      // page then shows unveiled rather than serialised error text.
      if (doc.querySelector("parsererror")) return svg;
      for (const g of doc.querySelectorAll("g.measure"))
        if (!shown.has(g.id)) g.classList.add("m-veil");
      return new XMLSerializer().serializeToString(doc);
    } catch {
      return svg;
    }
  }
  // Veiled pages, derived so the DOMParser round trip re-runs only when the
  // rendered pages or the task's measures change.
  const veiledSvgs = $derived.by(() => {
    const out: Record<number, string> = {};
    if (!preview) return out;
    for (const [n, svg] of Object.entries(preview.svgs)) {
      out[Number(n)] = veilSvg(svg);
    }
    return out;
  });

  // Render the encoding pages near the view (kept for later visits).
  function renderNear() {
    const tk = loadedVerovio();
    if (!preview || preview.loading || !tk || preview.pageCount === 0) return;
    let added = false;
    const svgs = { ...preview.svgs };
    for (const p of pvNearPages) {
      const n = p + 1;
      if (n <= preview.pageCount && !svgs[n]) {
        svgs[n] = renderPage(tk, n);
        added = true;
      }
    }
    if (added) preview = { ...preview, svgs };
  }
  // One row on. Back from partway down a row returns to that row's top first.
  function pvGo(delta: number) {
    if (!pvScroller) return;
    const next = pvSpreads[pagingRow(pvScroller, pvRows(), pvRow, delta)];
    if (next) showPage(next.pages[0]);
  }
  function pvSetView(v: "single" | "double") {
    pvView = v;
  }
  function pvSetFirstOnRight(on: boolean) {
    pvFirstOnRight = on;
  }

  /**
   * Which page a measure sits on, read from the facsimile's zones: the zone
   * at position `at` when given, else the first zone labelled `label`; -1
   * when the score has no facsimile to say.
   */
  export function pageOfMeasure(
    label: string,
    at: number | null = null,
  ): number {
    if (at !== null)
      return at < measureOrder.length
        ? zoneStart.findLastIndex((start) => start <= at)
        : -1;
    return (
      preview?.facs?.findIndex((pg) =>
        pg.zones.some((z) => z.label === label),
      ) ?? -1
    );
  }

  /** Scroll a page's row (0-based page) to the top of the scroll area. */
  export function showPage(page: number) {
    const row = pvSpreads.findIndex((s) => s.pages.includes(page));
    if (row < 0) return;
    pvAnchor = { page: pvSpreads[row].pages[0], frac: 0 };
    if (!pvScroller) return;
    scrollToRow(pvScroller, pvRows(), row);
    pvScrolled();
  }

  /** The first page of the row being read, 0-based. */
  export function currentPage(): number {
    return pvSpreads[pvRow]?.pages[0] ?? 0;
  }

  // The whole-page fit also scrolls the row being read to the top, so its
  // pages are in view from top to bottom.
  function pvFitWholePage() {
    const page = currentPage();
    pvFit = "page";
    tick().then(() => showPage(page));
  }

  // The measures in reading order: the facsimile's zone labels, page by page.
  const measureOrder = $derived(
    (preview?.facs ?? []).flatMap((pg) => pg.zones.map((z) => z.label)),
  );
  // Per facsimile page, the position of its first zone in measureOrder.
  const zoneStart = $derived.by(() => {
    let start = 0;
    return (preview?.facs ?? []).map((pg) => {
      const first = start;
      start += pg.zones.length;
      return first;
    });
  });
  // Each page is one Tab stop: its selected measure, else its first that can be
  // selected. A and D step from measure to measure.
  const tabStops = $derived(
    (preview?.facs ?? []).map((pg, p) => {
      const all = pg.zones.map((z, zi) => ({ z, zi }));
      return (
        all.find(({ z, zi }) => zoneSelected(p, zi, z.label)) ??
        all.find(({ zi }) => selectable(zoneStart[p] + zi))
      )?.zi;
    }),
  );
  // Whether the zone at position `zi` of page `p` is the selected measure.
  const zoneSelected = (p: number, zi: number, label: string): boolean =>
    selectedAt !== null ? selectedAt === zoneStart[p] + zi : selected === label;
  // The selected measure's position in measureOrder; -1 when not in it.
  const selectedIndex = (): number =>
    selected === null ? -1 : (selectedAt ?? measureOrder.indexOf(selected));
  // The position of the selectable measure before (-1) or after (1) the
  // selected one; -1 for none.
  const stepTarget = (dir: 1 | -1): number => {
    const i = selectedIndex();
    if (i < 0) return -1;
    for (let j = i + dir; j >= 0 && j < measureOrder.length; j += dir)
      if (selectable(j)) return j;
    return -1;
  };
  /** Whether a measure comes before (-1) or after (1) the selected one. */
  export function canStepMeasure(dir: 1 | -1): boolean {
    return stepTarget(dir) >= 0;
  }
  /** Select the measure before (-1) or after (1) the selected one. Keyboard
      focus on a measure moves with the selection. */
  export function stepMeasure(dir: 1 | -1) {
    const i = stepTarget(dir);
    if (i < 0) return;
    const focused = !!document.activeElement?.closest(".pv-zone");
    selectMeasure(measureOrder[i], i);
    if (focused)
      void tick().then(() =>
        pvScroller
          ?.querySelector<SVGElement>(`[data-measure="${i}"]`)
          ?.focus({ preventScroll: true }),
      );
  }
  // A and D on a measure with the focus while none is selected: from it on.
  function stepFrom(target: Element, dir: 1 | -1) {
    const at = Number(target.getAttribute("data-measure"));
    selectMeasure(measureOrder[at], at);
    stepMeasure(dir);
  }

  /** Clear the measure selection. */
  export function clearSelection() {
    if (selected !== null) selectMeasure(selected, selectedAt);
  }

  /** Show or hide the measure zones on the facsimile. */
  export function setZones(on: boolean) {
    showZones = on;
  }

  // Preview both sides of the score: the facsimile pages (when the score
  // references any) and the rendered encoding (when it holds measures).
  // Each load's number; a load finishing after a later one started is dropped.
  let loads = 0;
  async function loadPreview(
    given: UnitScore | null,
    failure: string | null,
    from: number,
  ) {
    const load = ++loads;
    const path = given?.name ?? "";
    // New text for the score already shown keeps the view and the selection.
    const again =
      given !== null &&
      preview?.key === path &&
      !preview.loading &&
      !preview.error;
    if (!again) {
      preview = {
        key: path,
        loading: true,
        pageCount: 0,
        encAspect: A4_ASPECT,
        svgs: {},
      };
      pvAnchor = { page: 0, frac: 0 };
      pvNearPages = [];
      // A selection belongs to the score it was made on.
      if (selected !== null) {
        selected = null;
        selectedAt = null;
        onmeasureselect?.(null, null);
      }
    }
    if (!given) {
      if (failure !== null)
        preview = {
          key: path,
          loading: false,
          error: `Preview failed: ${failure}`,
          pageCount: 0,
          encAspect: A4_ASPECT,
          svgs: {},
        };
      return;
    }
    try {
      const mei = given.document;
      const parsed = parseFacsimileMei(mei);

      let facs: PreviewPage[] | undefined;
      if (parsed.pages.length) {
        const urls = parsed.pages.map((_, index) => given.pages[index] ?? "");
        // A facsimile whose images are all unreachable (an encoding uploaded
        // without its page images) gets no facsimile pane — there is nothing
        // to show on it.
        if (urls.some((url) => url)) {
          facs = parsed.pages.map((pg, index) => ({
            url: urls[index],
            w: pg.width,
            h: pg.height,
            zones: pg.zones.map((z) => ({ box: z.box, label: z.label })),
          }));
        }
      }

      // A score without facsimile pages is rendered on A4 pages; a facsimile
      // score on pages of the facsimile's proportions, and only once its
      // measures exist (stage A has nothing to render). With encoded breaks
      // Verovio paginates on the <pb/> elements, so encoding pages line up
      // with the facsimile pages.
      let pageCount = 0;
      const aspects = parsed.pages
        .filter((pg) => pg.width > 0 && pg.height > 0)
        .map((pg) => pg.height / pg.width)
        .sort((a, b) => a - b);
      const encAspect = aspects.length
        ? aspects[Math.floor(aspects.length / 2)]
        : A4_ASPECT;
      if (!parsed.pages.length || parsed.hasMeasures) {
        const tk = await getVerovio();
        const ok = loadScore(tk, mei, {
          aspect: encAspect,
          encodedBreaks: parsed.hasBreaks,
          emptyStaves: emptyStaves ?? undefined,
        });
        if (!ok) throw new Error(`Verovio could not parse ${path}.`);
        pageCount = tk.getPageCount();
      }

      if (load === loads) {
        const tags = [...startTags(mei, "measure")].map(({ tag }) => tag);
        preview = {
          key: path,
          loading: false,
          facs,
          pageCount,
          encAspect,
          svgs: {},
          measureIds: tags.map(
            (tag) => /\bxml:id="([^"]*)"/.exec(tag)?.[1] ?? "",
          ),
          measureLabels: tags.map((tag) =>
            xmlUnescape(/\sn="([^"]*)"/.exec(tag)?.[1] ?? ""),
          ),
        };
        if (again) {
          renderNear();
          return;
        }
        const total = Math.max(facs?.length ?? 0, pageCount);
        await tick();
        if (load === loads) showPage(Math.min(from, Math.max(0, total - 1)));
      }
    } catch (e) {
      if (load === loads)
        preview = {
          key: path,
          loading: false,
          error: `Preview failed: ${(e as Error).message}`,
          pageCount: 0,
          encAspect: A4_ASPECT,
          svgs: {},
        };
    }
  }

  // The score loads when the caller hands it over, and again when another
  // score or new text is put in front of it, or its empty staves are switched.
  $effect(() => {
    void emptyStaves;
    const given = score;
    const failure = loadError;
    untrack(() => loadPreview(given, failure, startPage));
  });
</script>

<!-- Escape closes the view options, clears a measure selection, then the red
     mark, before the page's own Escape (closing the score view) sees it: the capture phase runs first, and
     the page skips a handled key. A and D select the measure before and
     after. -->
<svelte:window
  onpointerdown={(e) => {
    if (viewOpen && !(e.target as Element).closest(".viewmenu, .viewbtn"))
      viewOpen = false;
  }}
  onkeydowncapture={(e) => {
    if (e.key === "Escape" && (viewOpen || helpOpen) && !e.defaultPrevented) {
      e.preventDefault();
      viewOpen = helpOpen = false;
      return;
    }
    const marked = onunmark && flagged.size > 0;
    const focused = (e.target as Element).closest(".pv-zone");
    if (e.defaultPrevented || (selected === null && !marked && !focused))
      return;
    if (
      (e.target as Element).closest(
        "input, textarea, select, [contenteditable]",
      )
    )
      return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (selected !== null) clearSelection();
      else onunmark?.();
    } else if (
      (selected !== null || focused) &&
      (e.key === "a" || e.key === "A" || e.key === "d" || e.key === "D") &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey
    ) {
      e.preventDefault();
      const dir = e.key === "a" || e.key === "A" ? -1 : 1;
      if (selected === null) stepFrom(focused!, dir);
      else stepMeasure(dir);
    }
  }}
/>

<!-- The view options, in the toolbar as icons or in its ⋯ menu with their
     names. The boxes concern the facsimile, the empty staves the rendered
     encoding: where the other pane alone shows they are off and keep their
     place; a phone's row leaves them out. -->
{#snippet zonesButton(icons: boolean)}
  <button
    type="button"
    class="tbtn"
    class:tbtn-icon={icons}
    class:on={showZones}
    aria-pressed={showZones}
    disabled={!facsVisible}
    aria-label={icons ? "Show the measure boxes" : undefined}
    onclick={() => (showZones = !showZones)}
    title="Show or hide the measure boxes on the page"
    >{#if icons}<Icon name="eye" />{:else}Show the measure boxes{/if}</button
  >
{/snippet}
{#snippet stavesButton(icons: boolean)}
  <button
    type="button"
    class="tbtn"
    class:tbtn-icon={icons}
    class:on={showEmptyStaves}
    aria-pressed={showEmptyStaves}
    disabled={!encVisible}
    aria-label={icons ? "Empty staves" : undefined}
    onclick={() => (emptyStaves = !showEmptyStaves)}
    title="Show or hide the staves without notes in the rendered encoding. The first system always has all staves; while they are hidden, a system without any notes is blank."
    >{#if icons}<Icon name="empty-staves" />{:else}Empty staves{/if}</button
  >
{/snippet}
{#snippet viewOptions(icons: boolean)}
  {#if preview?.facs?.length}{@render zonesButton(icons)}{/if}
  {#if preview?.pageCount}{@render stavesButton(icons)}{/if}
  <PageSpreadControls
    view={pvView}
    firstOnRight={pvFirstOnRight}
    onview={pvSetView}
    onfirstonright={pvSetFirstOnRight}
    {icons}
  />
{/snippet}

<div class="preview" bind:clientWidth={pvW}>
  <div class="ptoolbar" style={`--desk-h:${pvScrollH}px`}>
    <ViewerToolbar narrow={pvNarrow}>
      <ZoomLevel
        bind:value={() => Math.round(pvZoom * 100), (v) => (pvZoom = v / 100)}
        bind:fit={pvFit}
        fitPage={pvNarrow ? undefined : pvFitPage * 100}
        layout={pvNarrow && coarse.current ? "pinch" : "steps"}
        onfitpage={pvFitWholePage}
      />
      <span class="vline"></span>
      {#if history && !pvNarrow}
        <button
          type="button"
          class="tbtn tbtn-icon"
          onclick={history.undo}
          disabled={!history.canUndo}
          aria-label="Undo"
          title="Undo the last change (Ctrl/Cmd+Z)"><Icon name="undo" /></button
        >
        <button
          type="button"
          class="tbtn tbtn-icon"
          onclick={history.redo}
          disabled={!history.canRedo}
          aria-label="Redo"
          title="Redo (Ctrl/Cmd+Shift+Z)"><Icon name="redo" /></button
        >
        <span class="vline"></span>
      {/if}
      {#if preview?.facs?.length}
        <div class="seg paneseg" role="group" aria-label="Panes">
          <button
            type="button"
            class:on={pane === "facs"}
            aria-pressed={pane === "facs"}
            aria-label="Facsimile"
            onclick={() => setPane("facs")}
            title="Show the page images of the source"
            ><Icon name="facsimile" /></button
          >
          <button
            type="button"
            class:on={pane === "enc"}
            aria-pressed={pane === "enc"}
            aria-label="Rendered encoding"
            onclick={() => setPane("enc")}
            title="Show the encoding rendered as notation"
            ><Icon name="notes" /></button
          >
          <button
            type="button"
            class:on={pane === "both"}
            aria-pressed={pane === "both"}
            aria-label="Side by side"
            onclick={() => setPane("both")}
            title="Show the facsimile and the rendered encoding next to each other"
            ><Icon name="side-by-side" /></button
          >
        </div>
      {/if}
      {#if pvNarrow && !pvPhoneMenu}
        <!-- A phone shows one page per row, and side by side its row has no
             room for the empty staves beside the boxes. -->
        {#if facsVisible}{@render zonesButton(true)}{/if}
        {#if showEnc && !showFacs}{@render stavesButton(true)}{/if}
      {:else if pvMenu}
        <button
          type="button"
          class="tbtn tbtn-icon viewbtn"
          class:on={viewOpen}
          aria-label={pvPhoneMenu ? "View options and help" : "View options"}
          aria-expanded={viewOpen}
          aria-controls={`${uid}-view`}
          onclick={() => {
            viewOpen = !viewOpen;
            helpOpen = false;
          }}><Icon name="more" size={18} /></button
        >
      {:else}
        {@render viewOptions(true)}
      {/if}
      {#snippet end()}
        <PageNav
          label={pvLabel}
          total={pvPageTotal}
          compact
          atStart={pvAtTop}
          atEnd={pvAtEnd}
          ongo={pvGo}
        />
        {#if help && !pvNarrow}
          <span class="vline"></span>
          <button
            type="button"
            class="tbtn tbtn-icon"
            class:on={helpOpen}
            aria-label="Editor help"
            aria-expanded={helpOpen}
            aria-controls={`${uid}-help`}
            onclick={() => {
              helpOpen = !helpOpen;
              viewOpen = false;
            }}><Icon name="help" size={18} /></button
          >
        {/if}
      {/snippet}
    </ViewerToolbar>
    {#if help && helpOpen}
      <EditorHelp
        id={`${uid}-help`}
        groups={help}
        onclose={() => (helpOpen = false)}
      />
    {/if}
    {#if viewOpen && pvMenu}
      <div
        id={`${uid}-view`}
        class="popover viewmenu presses-docked"
        {@attach atViewButton}
        role="group"
        aria-label={pvPhoneMenu ? "View options and help" : "View options"}
      >
        {#if pvPhoneMenu}
          {#if preview?.facs?.length}{@render zonesButton(false)}{/if}
          {#if preview?.pageCount}{@render stavesButton(false)}{/if}
          {#if history}
            <button
              type="button"
              class="btn"
              onclick={history.undo}
              disabled={!history.canUndo}><Icon name="undo" />Undo</button
            >
            <button
              type="button"
              class="btn"
              onclick={history.redo}
              disabled={!history.canRedo}><Icon name="redo" />Redo</button
            >
          {/if}
          {#if help}
            <button
              type="button"
              class="btn"
              onclick={() => {
                helpOpen = true;
                viewOpen = false;
              }}><Icon name="help" size={16} />Help</button
            >
          {/if}
        {:else}
          {@render viewOptions(false)}
        {/if}
      </div>
    {/if}
  </div>
  <div
    class="pbody-panes"
    {@attach zoomGestures({
      get: () => pvZoom,
      set: (z) => {
        pvZoom = Math.min(PV_ZOOM_MAX, Math.max(PV_ZOOM_MIN, z));
        pvFit = null;
      },
    })}
  >
    {#if !preview || preview.loading}
      <p class="muted pnote">Loading the score…</p>
    {:else if preview.error}
      <p class="perr">{preview.error}</p>
    {:else}
      <!-- Keyed on the pane choice so a pane that survives the switch is still
           rebuilt: its size binding otherwise stops reporting once its
           sibling pane is removed. -->
      {#key pane}
        {#if showFacs || showEnc}
          <div class="pane">
            <div
              class="pv-scroll"
              class:noh={pvZoom <= 1}
              bind:this={pvScroller}
              bind:clientWidth={pvScrollW}
              bind:clientHeight={pvScrollH}
              onscroll={pvScrolled}
            >
              {#each pvSpreads as sp, r (r)}
                <div
                  class="pv-row"
                  style={`width:${pvZoom * 100}%`}
                  bind:this={pvRowEls[r]}
                >
                  {#if showFacs && preview.facs}
                    <div class="pv-spread">
                      {#if sp.lonelySide === "right"}<div
                          class="pv-spacer"
                        ></div>{/if}
                      {#each sp.pages as p (p)}
                        {@const pg = preview.facs[p]}
                        {@const near = pvNearPages.includes(p)}
                        <figure class="pv-page">
                          {#if pg}
                            <figcaption class="page-label">
                              Page {p + 1} · Facsimile
                            </figcaption>
                            {#if pg.url && failedFacs[pg.url]}
                              <Notice
                                tone="err"
                                title={`The facsimile of page ${p + 1} could not be loaded`}
                                detail="The zones are shown without their reference image."
                              />
                            {/if}
                            <div class="pv-facs" bind:clientWidth={pvPageW[p]}>
                              <svg
                                class="sheet"
                                viewBox={`0 0 ${pg.w} ${pg.h}`}
                                role="img"
                                aria-label={`Facsimile page ${p + 1}`}
                              >
                                {#if pg.url && near}
                                  <image
                                    href={pg.url}
                                    width={pg.w}
                                    height={pg.h}
                                    onerror={() => void imageFailed(pg.url)}
                                  />
                                {:else}
                                  <rect
                                    width={pg.w}
                                    height={pg.h}
                                    fill="#f3f3f0"
                                  />
                                {/if}
                                {#if showZones && near}
                                  {#each pg.zones as z, zi (zi)}
                                    {@const veiled = zoneVeiled(p, zi)}
                                    {#if veiled}
                                      <rect
                                        class="pv-zone veiled"
                                        class:flagged={flagged.has(
                                          zoneStart[p] + zi,
                                        )}
                                        vector-effect="non-scaling-stroke"
                                        aria-hidden="true"
                                        x={z.box.ulx}
                                        y={z.box.uly}
                                        width={z.box.lrx - z.box.ulx}
                                        height={z.box.lry - z.box.uly}
                                      />
                                    {:else}
                                      <rect
                                        class="pv-zone"
                                        vector-effect="non-scaling-stroke"
                                        class:flagged={flagged.has(
                                          zoneStart[p] + zi,
                                        )}
                                        class:sel={zoneSelected(p, zi, z.label)}
                                        role="button"
                                        tabindex={tabStops[p] === zi ? 0 : -1}
                                        data-measure={zoneStart[p] + zi}
                                        aria-label={`Measure ${z.label}${lockedAt.has(zoneStart[p] + zi) ? ", anchored" : ""}: highlight in both panes`}
                                        x={z.box.ulx}
                                        y={z.box.uly}
                                        width={z.box.lrx - z.box.ulx}
                                        height={z.box.lry - z.box.uly}
                                        onclick={() =>
                                          selectMeasure(
                                            z.label,
                                            zoneStart[p] + zi,
                                          )}
                                        onkeydown={(e) => {
                                          if (
                                            e.key === "Enter" ||
                                            e.key === " "
                                          ) {
                                            e.preventDefault();
                                            selectMeasure(
                                              z.label,
                                              zoneStart[p] + zi,
                                            );
                                          }
                                        }}
                                      />
                                    {/if}
                                  {/each}
                                {/if}
                                <!-- The numbers above all boxes. -->
                                {#if showZones && near}
                                  {#each pg.zones as z, zi (zi)}
                                    {@const sel = zoneSelected(p, zi, z.label)}
                                    {@const red = flagged.has(
                                      zoneStart[p] + zi,
                                    )}
                                    <g
                                      style:--label-on={sel
                                        ? "var(--paper-select)"
                                        : red
                                          ? "var(--paper-flag)"
                                          : undefined}
                                    >
                                      <MeasureMarks
                                        zone={z}
                                        fs={fontOn(p, pg, z)}
                                        system={false}
                                        on={sel || red}
                                        marks={false}
                                      />
                                    </g>
                                  {/each}
                                {/if}
                                {#if focused && near}
                                  {#each pg.zones as z, zi (zi)}
                                    {#if zoneVeiled(p, zi)}
                                      <rect
                                        class="pv-veil"
                                        vector-effect="non-scaling-stroke"
                                        x={z.box.ulx}
                                        y={z.box.uly}
                                        width={z.box.lrx - z.box.ulx}
                                        height={z.box.lry - z.box.uly}
                                      />
                                    {/if}
                                  {/each}
                                {/if}
                              </svg>
                              {#if showZones && near}
                                <MeasureLocks places={locksOn(p, pg)} />
                              {/if}
                            </div>
                          {/if}
                        </figure>
                      {/each}
                      {#if sp.lonelySide === "left"}<div
                          class="pv-spacer"
                        ></div>{/if}
                    </div>
                  {/if}
                  {#if showEnc}
                    <div class="pv-spread">
                      {#if sp.lonelySide === "right"}<div
                          class="pv-spacer"
                        ></div>{/if}
                      {#each sp.pages as p (p)}
                        <figure class="pv-page">
                          <!-- A page past the encoding's last keeps an unseen
                               caption, so the sheets beside it stay level. -->
                          <figcaption
                            class="page-label"
                            class:blank={p >= preview.pageCount}
                            title="The current encoding, rendered with Verovio"
                          >
                            Page {p + 1} · Encoding
                          </figcaption>
                          <RenderedPage
                            svg={veiledSvgs[p + 1] ?? ""}
                            aspect={preview.encAspect}
                            {markOf}
                            anchored={lockedIds}
                            onclick={encClick}
                          />
                        </figure>
                      {/each}
                      {#if sp.lonelySide === "left"}<div
                          class="pv-spacer"
                        ></div>{/if}
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
          </div>
        {/if}
        {#if encVisible && !showEnc && preview.facs?.length}
          <div class="pane">
            <p class="muted pnote">
              No encoding to render yet — the measures are generated when the
              measure correction is submitted.
            </p>
            <div class="pane-cap">Current encoding</div>
          </div>
        {/if}
      {/key}
    {/if}
  </div>
</div>

<style>
  .preview {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    /* The toolbar reacts to the width of the preview, which is narrower than
       the window wherever a rail sits beside it. */
    container-type: inline-size;
  }

  /* -------------------------------------------------------------- toolbar */
  /* The shared viewer toolbar (ViewerToolbar) on one line, and the menu that
     opens from it. */
  .ptoolbar {
    flex: none;
    position: relative;
    margin-bottom: 10px;
  }
  .paneseg {
    flex: none;
  }
  /* Narrow (PV_NARROW, a phone): the toolbar is one row at touch size
     (ViewerToolbar) in the same order: the zoom, the pane switch, the boxes or
     the empty staves, the paging. On a touch screen the toolbar moves below the
     pages, within thumb reach, and a pinch zooms: no zoom buttons or
     readout. */
  @media (pointer: coarse) {
    @container (max-width: 559px) {
      .ptoolbar {
        order: 2;
        margin: 8px 0 0;
      }
      /* What the toolbar opens stands over the pages above it. */
      .ptoolbar .viewmenu,
      .ptoolbar :global(.helppanel) {
        top: auto;
        bottom: 100%;
        margin: 0 0 8px;
      }
    }
  }
  /* ---------------------------------------------------------------- panes */
  .pbody-panes {
    /* A pinch zooms the pages (zoomGestures), not the window. */
    touch-action: pan-x pan-y;
    flex: 1;
    min-height: 0;
    background: var(--bg-inset);
    box-shadow: var(--shadow-inset);
    border-radius: 10px;
    display: flex;
    gap: 10px;
    padding: 10px;
  }
  .pane {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-height: 0;
  }
  .pane-cap {
    font-size: 11.5px;
    color: var(--ink-soft);
    text-align: center;
    flex: none;
    padding-bottom: 2px;
  }
  .pnote,
  .perr {
    margin: 0;
    padding: 14px;
    font-size: 12px;
  }
  .perr {
    color: var(--danger);
  }
  /* The scroll position is kept by page (see pvAnchor), not by the browser. */
  .pv-scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    overflow-anchor: none;
  }
  /* At 100% zoom and below the spread fits the pane's width, so no sideways
     scrollbar can appear (a vertical scrollbar that takes up space would
     otherwise provoke one). */
  .pv-scroll.noh {
    overflow-x: hidden;
  }
  /* One row per spread: the facsimile pages and the rendered pages side by
     side. Its width is the zoom level, so it must be free to fall below the
     pane's width — no min-width. Centred, so the fold of a two-page spread
     sits in the middle of the pane and a lone page keeps its side of it. */
  .pv-row {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    box-sizing: border-box;
    margin-inline: auto;
  }
  .pv-row + .pv-row {
    margin-top: 14px;
  }
  .pv-spread {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    gap: 14px;
    align-items: flex-start;
  }
  .pv-spacer,
  .pv-page {
    flex: 1 1 0;
    min-width: 0;
  }
  .pv-page {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .pv-facs {
    position: relative;
  }
  .pv-facs > svg {
    width: 100%;
    height: auto;
    display: block;
    box-shadow: var(--shadow-paper);
  }
  .pv-page figcaption.blank {
    visibility: hidden;
  }
  /* Strokes are screen pixels — the markup sets
     vector-effect="non-scaling-stroke" — so they stay even at every zoom. */
  .pv-zone {
    fill: rgba(109, 195, 255, 0.12);
    stroke: rgba(var(--paper-select), 0.55);
    stroke-width: 1.5;
    cursor: pointer;
  }
  .pv-zone.veiled {
    cursor: default;
  }
  .pv-zone.flagged {
    fill: rgba(var(--paper-flag), 0.1);
    stroke: rgb(var(--paper-flag));
    stroke-width: 2.5;
  }
  .pv-zone.sel {
    fill: rgba(var(--paper-select), 0.18);
    stroke: rgb(var(--paper-select));
    stroke-width: 2.5;
  }
  /* A measure outside the task: a white veil with a dashed edge over its
     zone and label, the scan under it still readable; not selectable. */
  .pv-veil {
    fill: rgba(255, 255, 255, 0.62);
    stroke: var(--line-input);
    stroke-width: 1;
    stroke-dasharray: 4 3;
    pointer-events: none;
  }
</style>
