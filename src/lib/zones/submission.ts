// What the measure correction saves and submits: the draft of the boxes,
// the submission's input, and why a submission is not possible yet.

import type { PageModel } from "../mei-facsimile.ts";
import {
  layoutRecord,
  sameStaff,
  type CocoLayout,
  type LayoutInstruments,
  type LayoutRecord,
} from "../omr-layout.ts";
import type { OmrPipeline } from "../omr-client.ts";
import { namingProblem, pruneInstruments } from "../instrument-naming.ts";
import { serializeOmrRecord } from "../omr-record.ts";
import type { PieceRecognition } from "../omr-piece-recognition.ts";
import {
  layerItems,
  outsideRegions,
  STEP_LAYERS,
  toPageModels,
  type EditPage,
  type Layer,
} from "./edit-pages.ts";

/** The editor's work as the draft and the submission take it. */
export interface ZoneWork {
  readonly omr: boolean;
  /** The task names the instruments. */
  readonly naming: boolean;
  readonly pages: EditPage[];
  /** The layout model's raw output per page index from this session. */
  readonly rawLayouts: Record<number, CocoLayout>;
  /** Every instrument named in the session. */
  readonly named: LayoutInstruments;
  readonly recognition: PieceRecognition | null;
}

/** What decides whether the work can be submitted. */
export interface SubmitState {
  readonly omr: boolean;
  readonly naming: boolean;
  /** The task's layout steps (LAYOUT_TASK_STEPS); empty for none. */
  readonly steps: number[];
  readonly pages: EditPage[];
  /** The pages shown in each step. */
  readonly seen: Record<Layer, number[]>;
  readonly named: LayoutInstruments;
  /** The instruments some staff box shows. */
  readonly shownNamed: LayoutInstruments;
  /** The pages as the instruments step reads them. */
  readonly namingModels: PageModel[];
  /** The staff boxes of a transcription in progress; null when none runs. */
  readonly runningKey: string | null;
  /** The staff boxes the transcription describes. */
  readonly recognisedKey: string;
  /** The current staff boxes. */
  readonly staffKey: string;
}

export const pageList = (ps: number[]) => ps.map((p) => p + 1).join(", ");
export const pagesWord = (ps: number[]) =>
  `${ps.length === 1 ? "page" : "pages"} ${pageList(ps)}`;

/** What is still to be looked at before `what`; null for no page. */
export const lookAt = (ps: number[], what = "submitting"): string | null =>
  ps.length ? `Look at ${pagesWord(ps)} before ${what}.` : null;

/** The pages with boxes in a layer that were not on screen in its step. */
export const unseenPages = (
  { pages, seen }: Pick<SubmitState, "pages" | "seen">,
  layer: Layer,
): number[] =>
  pages.flatMap((pg, p) =>
    seen[layer].includes(p) || !layerItems(pg, layer).length ? [] : [p],
  );

/** The first page still to be looked at, with the layout step it belongs to
    (null for a task without steps); null when all were shown. */
export function firstUnseen(
  s: Pick<SubmitState, "omr" | "steps" | "pages" | "seen">,
): { page: number; step: number | null } | null {
  for (const step of s.omr ? s.steps : [null]) {
    const layer = step === null ? "measures" : STEP_LAYERS[step - 1];
    const page = layer && unseenPages(s, layer)[0];
    if (typeof page === "number") return { page, step };
    // Boxes outside the piece block the submission before a later step does.
    if (layer && outsideRegions(s.pages, layer).length) return null;
  }
  return null;
}

// Why the staff boxes cannot be submitted: two on one staff, or a page with
// staves and no measures or the other way round.
function staffProblem(pages: EditPage[]): string | null {
  // The naming asks for an instrument for every box.
  for (const [p, { staves }] of pages.entries())
    for (const [i, { box }] of staves.entries()) {
      const other = staves.findIndex(
        (staff, k) => k > i && sameStaff(box, staff.box),
      );
      if (other > 0)
        return `Page ${p + 1} has two boxes on one staff (staves ${i + 1} and ${other + 1}). Delete one of them before submitting.`;
    }
  const noMeasures = pages.flatMap((pg, p) =>
    pg.staves.length && !pg.zones.length ? [p] : [],
  );
  if (noMeasures.length) {
    return `${noMeasures.length === 1 ? "Page" : "Pages"} ${pageList(noMeasures)} ${noMeasures.length === 1 ? "has" : "have"} staff boxes but no measures. Delete the staff boxes before submitting.`;
  }
  const noStaves = pages.flatMap((pg, p) =>
    pg.zones.length && !pg.staves.length ? [p] : [],
  );
  if (noStaves.length)
    return `${noStaves.length === 1 ? "Page" : "Pages"} ${pageList(noStaves)} ${noStaves.length === 1 ? "has" : "have"} measures but no staff boxes. Draw the staff boxes before submitting.`;
  return null;
}

/** The task's layout steps the submission is refused for: their boxes lie
    outside the piece or, in the staff boxes, do not fit the measures. */
export const wrongSteps = (s: Pick<SubmitState, "steps" | "pages">): number[] =>
  s.steps.filter((step) => {
    const layer = STEP_LAYERS[step - 1];
    return (
      (!!layer && outsideRegions(s.pages, layer).length > 0) ||
      (step === 1 && staffProblem(s.pages) !== null)
    );
  });

// Why the task cannot be submitted yet, or null when it can. Submission
// waits until every page with boxes in a step has been on screen in that
// step: a page without any (no music, no braces) is a valid result that
// needs no look.
export function submitBlock(s: SubmitState): string | null {
  const unseen = (layer: Layer) => unseenPages(s, layer);
  // The score holds the piece's own boxes only.
  const outside = (layer: Layer, where = "") => {
    const pages = outsideRegions(s.pages, layer);
    return pages.length
      ? `Remove the boxes outside this piece on ${pagesWord(pages)}${where} before submitting. "Show the whole page" shows them.`
      : null;
  };
  if (!s.omr) {
    return lookAt(unseen("measures")) ?? outside("measures");
  }
  for (const [i, step] of s.steps.entries()) {
    const layer = STEP_LAYERS[step - 1];
    if (!layer) continue;
    const where = s.steps.length > 1 ? ` in step ${i + 1}` : "";
    const pending = unseen(layer);
    if (pending.length) {
      return `Look at ${pagesWord(pending)}${where} before submitting.`;
    }
    const block = outside(layer, where);
    if (block) return block;
  }
  if (s.steps.includes(1)) {
    const problem = staffProblem(s.pages);
    if (problem) return problem;
  }
  if (!s.naming) return null;
  if (!s.named.fixed)
    return "Name the other systems (Other systems) before submitting.";
  const problem = namingProblem(s.shownNamed, s.namingModels);
  if (problem) return problem;
  if (s.runningKey !== null)
    return "Wait until the staves are transcribed before submitting.";
  if (s.recognisedKey !== s.staffKey)
    return "The staves have to be transcribed before submitting.";
  return null;
}

// The raw layouts go with the submission when this session detected every page.
export const rawLayoutRecord = (w: ZoneWork, layoutModel: OmrPipeline) =>
  w.pages.every((_, p) => w.rawLayouts[p])
    ? layoutRecord(
        layoutModel,
        w.pages.map((pg, p) => ({ image: pg.image, layout: w.rawLayouts[p] })),
      )
    : undefined;

// The instruments with only those some staff box shows. `named` keeps
// every instrument named in the session, so an undo can return to one.
export const shownInstruments = (w: ZoneWork): LayoutInstruments =>
  pruneInstruments(w.named, toPageModels(w.pages, w.omr));

/** The work as a draft keeps it. */
export interface ZoneDraft {
  pages: PageModel[];
  /** The pages are a layout correction's. */
  layout?: boolean;
  /** The layout model's raw output, when detection ran in this session. */
  rawLayout?: LayoutRecord;
  instruments?: LayoutInstruments;
  /** The transcription record. */
  omr?: string;
}

/** The draft of the work: the pages, and for an OMR-prepared piece its side files. */
export function draftInput(w: ZoneWork, layoutModel: OmrPipeline): ZoneDraft {
  return w.omr
    ? {
        pages: toPageModels(w.pages, w.omr),
        layout: true,
        rawLayout: rawLayoutRecord(w, layoutModel),
        ...(w.naming ? { instruments: shownInstruments(w) } : {}),
        ...(w.naming && w.recognition
          ? { omr: serializeOmrRecord(w.recognition.record) }
          : {}),
      }
    : { pages: toPageModels(w.pages, w.omr) };
}

/** A layout correction's submission, without its task id. */
export const layoutSubmission = (w: ZoneWork, layoutModel: OmrPipeline) => ({
  pages: toPageModels(w.pages, w.omr),
  layout: rawLayoutRecord(w, layoutModel),
  ...(w.naming ? { instruments: shownInstruments(w) } : {}),
  ...(w.naming && w.recognition
    ? { omr: serializeOmrRecord(w.recognition.record) }
    : {}),
});
