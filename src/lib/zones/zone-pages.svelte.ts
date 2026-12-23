// The measure correction's working copy: the pages with their measure,
// staff and grand-staff boxes, the instruments the instruments step named,
// the layout model's raw output from this session and the pages shown in
// each step; the measures' flags and numbers, and the copies the editor's
// undo history keeps.

import type { BoxEditor } from "../box-editor.svelte.ts";
import type { Division, MeasureBox, MeasureSign } from "../mei-facsimile.ts";
import { MEASURE_SIGNS } from "../mei-facsimile.ts";
import type { ProposedMeasure } from "../encoding-proposal.ts";
import type { CocoLayout, LayoutInstruments } from "../omr-layout.ts";
import { NO_INSTRUMENTS } from "../instrument-naming.ts";
import {
  boxZone,
  clonePages,
  editPagesFrom,
  layerItems,
  type EditPage,
  type Layer,
} from "./edit-pages.ts";
import {
  openPages,
  placeBoxes,
  withEncodingBoxes,
  type EncodingBoxes,
} from "./encoding-boxes.ts";
import type { CorrectorInput } from "./host.ts";
import {
  pbAt,
  renumber,
  resort,
  resortStaves,
  rowStarts,
  sectionLocked,
  setDivision,
  toggleDefChange,
} from "./measures.ts";
import { proposalText, withProposal } from "./proposal.ts";
import { outline as outlineOf, type SegmentScope } from "./segments.ts";

/** One step of the undo history. */
export type ZoneSnapshot = { pages: EditPage[]; named: LayoutInstruments };
/** The editor of the active layer's boxes. */
export type ZoneEditor = BoxEditor<{ box: MeasureBox }, ZoneSnapshot>;

export interface ZonePagesHost {
  canEdit(): boolean;
  /** Record the change as one undoable step. */
  commit(): void;
  /** The segment open in the repeats and endings; null in other tasks. */
  segment(): SegmentScope | null;
}

export class ZonePages {
  pages = $state<EditPage[]>([]);
  // The instruments the instruments step named, in score order; each staff
  // box names its score staff (EditStaff.staff).
  named = $state<LayoutInstruments>(NO_INSTRUMENTS);
  // The layout model's raw output per page index, kept from a detection run
  // in this session for the submission; outside the edit history.
  rawLayouts = $state<Record<number, CocoLayout>>({});
  // The pages shown in each step.
  seen = $state<Record<Layer, number[]>>({
    staves: [],
    grandstaves: [],
    measures: [],
  });
  #host: ZonePagesHost;

  constructor(host: ZonePagesHost) {
    this.#host = host;
  }

  measureCount = $derived(this.pages.reduce((n, p) => n + p.zones.length, 0));
  staffCount = $derived(this.pages.reduce((n, p) => n + p.staves.length, 0));
  grandstaffCount = $derived(
    this.pages.reduce((n, p) => n + p.grandstaves.length, 0),
  );
  movementCount = $derived(
    1 +
      this.pages.reduce(
        (n, pg, p) =>
          n +
          pg.zones.filter((z, i) => z.division === "mdiv" && (p > 0 || i > 0))
            .length,
        0,
      ),
  );

  // What the piece's uploaded encoding proposes; null for none.
  #proposal = $state.raw<ProposedMeasure[] | null>(null);
  // The pages with the encoding's marks in place of their own; null without
  // a proposal, or when they carry all its marks.
  #proposed = $derived.by(
    () =>
      this.#proposal &&
      withProposal(this.pages, this.#proposal, this.#host.segment()),
  );
  /** What the encoding proposes and the pages do not carry yet, as counts;
      '' for nothing. */
  proposed = $derived.by(() =>
    this.#proposal && this.#proposed
      ? proposalText(this.#proposal, this.#host.segment())
      : "",
  );
  /** Put the encoding's marks in place of the pages' own, as one step. */
  takeProposal() {
    if (!this.#host.canEdit() || !this.#proposed) return;
    this.pages = this.#proposed;
    this.#host.commit();
  }

  // The measure boxes the piece's uploaded encoding holds, null for none; the
  // page a person named for the first of its pages; whether they are drawn.
  #encoding = $state.raw<EncodingBoxes | null>(null);
  #sizes = $state.raw<{ width: number; height: number }[]>([]);
  encodingFirst = $state<number | undefined>();
  encodingShown = $state(true);
  /** Where the encoding's boxes stand on the pages; null without any. */
  encodingPlaced = $derived(
    this.#encoding &&
      placeBoxes(this.#encoding, this.#sizes, this.encodingFirst),
  );
  /** The pages with boxes of the encoding still to be taken over. */
  encodingOpen = $derived(
    this.encodingPlaced ? openPages(this.pages, this.encodingPlaced.boxes) : [],
  );
  /** Put the encoding's boxes in place of the measures of the pages `list`, as
      one step. */
  takeEncodingBoxes(list: number[]) {
    if (!this.#host.canEdit() || !this.encodingPlaced || !list.length) return;
    this.pages = withEncodingBoxes(this.pages, this.encodingPlaced.boxes, list);
    this.#host.commit();
  }

  /** The movements and segments, as the segmentation lists them. */
  outline = $derived(outlineOf(this.pages));

  /** A page's boxes in a layer. */
  items(p: number, layer: Layer): { box: MeasureBox }[] {
    return layerItems(this.pages[p], layer);
  }

  /** Fill the working copy from a loaded task. */
  load(d: CorrectorInput) {
    this.rawLayouts = {};
    this.seen = { staves: [], grandstaves: [], measures: [] };
    this.named = d.instruments ?? NO_INSTRUMENTS;
    this.pages = editPagesFrom(d);
    this.#proposal = d.proposal ?? null;
    this.#encoding = d.encodingBoxes?.surfaces.length ? d.encodingBoxes : null;
    this.#sizes = d.model.pages.map(({ width, height }) => ({ width, height }));
    this.encodingFirst = undefined;
    this.encodingShown = true;
  }

  /** Add the pages shown in a step to those seen in it. */
  markSeen(layer: Layer, shown: number[]) {
    const added = shown.filter((p) => !this.seen[layer].includes(p));
    if (added.length) this.seen[layer] = [...this.seen[layer], ...added];
  }

  // Add a box to a page's layer; returns its index.
  addBox(p: number, layer: Layer, box: MeasureBox): number {
    if (layer !== "measures") this.pages[p][layer].push({ box });
    else this.pages[p].zones.push(boxZone(box));
    return this.items(p, layer).length - 1;
  }

  /** Re-sort a page's boxes of a layer after their geometry changed. */
  resortLayer(p: number, layer: Layer) {
    if (layer === "measures") resort(this.pages, p);
    else resortStaves(this.pages, p, layer);
  }

  // The instruments' names are undone with the boxes they name.
  snapshot(): ZoneSnapshot {
    return {
      pages: clonePages(this.pages),
      named: $state.snapshot(this.named),
    };
  }
  restore(s: ZoneSnapshot) {
    this.pages = clonePages(s.pages);
    this.named = structuredClone(s.named);
  }

  // A flag set to what the rows give follows the rows again.
  toggleSb(p: number, z: number) {
    if (!this.#host.canEdit() || pbAt(z)) return;
    const zone = this.pages[p].zones[z];
    const next = !zone.sb;
    zone.sbOverride =
      next === rowStarts(this.pages, p).has(zone.box) ? null : next;
    zone.sb = next;
    this.#host.commit();
  }
  // Sets or clears a movement start; each movement counts its measures from
  // 1. A section start becomes a movement start.
  toggleSection(p: number, z: number) {
    if (!this.#host.canEdit() || sectionLocked(p, z)) return;
    const zone = this.pages[p].zones[z];
    zone.division = zone.division === "mdiv" ? undefined : "mdiv";
    renumber(this.pages);
    this.#host.commit();
  }
  // The segmentation: what a measure starts (undefined: nothing), the names
  // of a movement and a section, kept on their first measure, and the
  // places where the key or time signature changes. Removing a division
  // joins its measures to the segment before (setDivision).
  setDivision(p: number, z: number, division: Division | undefined) {
    if (!this.#host.canEdit()) return;
    if (setDivision(this.pages, p, z, division)) this.#host.commit();
  }
  // Each keystroke sets the name; the field's change event records the step.
  setName(p: number, z: number, level: Division, value: string) {
    if (!this.#host.canEdit()) return;
    const zone = this.pages[p].zones[z];
    const name = value.trim() ? value : undefined;
    if (level === "mdiv") zone.mdivName = name;
    else zone.sectionName = name;
  }
  toggleDefChange(p: number, z: number) {
    if (!this.#host.canEdit()) return;
    if (toggleDefChange(this.pages, p, z)) this.#host.commit();
  }

  togglePickup(p: number, z: number) {
    if (!this.#host.canEdit()) return;
    this.pages[p].zones[z].pickup = !this.pages[p].zones[z].pickup;
    renumber(this.pages);
    this.#host.commit();
  }

  // Repeat barlines at the measure's start or end, the ending it belongs to
  // ('' for none) and its navigation signs.
  toggleRepeat(p: number, z: number, side: "start" | "end" | "both") {
    if (!this.#host.canEdit()) return;
    const zone = this.pages[p].zones[z];
    // The measure's end carries a repeat end or a double repeat, not both.
    if (side === "start") zone.rptStart = !zone.rptStart;
    else if (side === "end") {
      zone.rptEnd = !zone.rptEnd;
      if (zone.rptEnd) zone.rptBoth = false;
    } else {
      zone.rptBoth = !zone.rptBoth;
      if (zone.rptBoth) zone.rptEnd = false;
    }
    this.#host.commit();
  }
  setEnding(p: number, z: number, ending: string) {
    if (!this.#host.canEdit()) return;
    this.pages[p].zones[z].ending = ending || undefined;
    this.#host.commit();
  }
  toggleSign(p: number, z: number, sign: MeasureSign) {
    if (!this.#host.canEdit()) return;
    const zone = this.pages[p].zones[z];
    const on = zone.signs?.includes(sign);
    zone.signs = MEASURE_SIGNS.filter((s) =>
      s === sign ? !on : zone.signs?.includes(s),
    );
    this.#host.commit();
  }

  setLabel(p: number, z: number, value: string) {
    this.pages[p].zones[z].override = value.trim() === "" ? null : value.trim();
    renumber(this.pages);
  }
}
