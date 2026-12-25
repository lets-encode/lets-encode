// The rendered score as the score definition editor's surface: the row of the
// movement's opening and its changes (score-row.ts), where each sign stands in
// the rendering, the staves selected, what is open to be chosen, and the edits
// made there. The values are the form's (SetupModel) and the changes'
// (DefinitionStarts).

import { tick, untrack } from "svelte";
import { SvelteSet } from "svelte/reactivity";
import {
  isPercussion,
  sameTime,
  type StaffGroupModel,
  type StaffModel,
  type TimeSignature,
} from "../mei-facsimile.ts";
import {
  clefOption,
  isTablature,
  settleKey,
  transOf,
  unpitched,
} from "../staff-edit.ts";
import { spanProblem } from "../staff-groups.ts";
import { concertKeysigs } from "../transposition.ts";
import {
  changesNothing,
  type DefinitionStarts,
} from "./definition-starts.svelte.ts";
import { clefOfName, isGrandStaffName } from "./instrument-guess.ts";
import type { DefinitionPlace } from "./segment-definitions.ts";
import {
  MAX_STAVES,
  newGroup,
  plainStaff,
  withoutNames,
  withoutStaves,
} from "./score-def.ts";
import { scoreRowMei, SPACER_PREFIX, type RowColumn } from "./score-row.ts";
import type { SetupEditor } from "./setup-editor.svelte.ts";

/** Left and right edge, in CSS pixels from the drawing's left edge. */
export interface Extent {
  left: number;
  right: number;
}
/** A measure of the row: its place in the score, and where its signs are. */
export interface ColumnPlace {
  measure: number;
  label: string;
  /** From its first line to its last. */
  extent: Extent;
  key: Extent;
  time: Extent;
}
/** Where a staff stands, in CSS pixels from the drawing's top: its lines, and
    the band up to halfway to its neighbours. */
export interface StaffPlace {
  /** Its place (0-based) in the definition. */
  staff: number;
  top: number;
  bottom: number;
  from: number;
  to: number;
}
export interface SurfaceGeometry {
  /** The staves drawn, from top to bottom. */
  staves: StaffPlace[];
  columns: ColumnPlace[];
  clef: Extent;
  /** The left end of the staff lines. */
  start: number;
  /** The size up to the last staff, without the spacer. */
  width: number;
  height: number;
}

/** Whom a key or time signature is set for: every staff, or the one it was
    opened on or those selected with it. */
export type SignScope = "all" | "staves";

/** What is open beside a sign of the score. */
export type Choice =
  | { kind: "name"; staff: StaffModel }
  | { kind: "clef"; staff: StaffModel }
  | {
      kind: "key" | "time";
      staff: StaffModel;
      /** The measure it stands at. */
      measure: number;
      scope: SignScope;
      /** Opened from the heading, for every staff. */
      heading?: boolean;
    }
  | { kind: "staff"; staff: StaffModel }
  | { kind: "join"; from: number; to: number }
  | { kind: "group"; group: StaffGroupModel }
  /** The change at a measure of the row. */
  | { kind: "measure"; measure: number }
  /** The number of a measure to show. */
  | { kind: "add" };

/** The key of a place that can be clicked, `data-cell` in the score. */
export const cellOf = (
  kind: "staff" | "name" | "clef" | "key" | "time",
  staff: number,
  measure?: number,
) => `${kind}:${staff}${measure === undefined ? "" : `:${measure}`}`;
export const groupCell = (group: StaffGroupModel) =>
  `group:${group.start}-${group.end}`;

export interface ScoreSurfaceHost {
  /** The MEI header of the piece; null before the load. */
  headXml(): string | null;
  canEdit(): boolean;
  /** Whether the piece's staves are fixed (FacsimileTaskData.stavesFixed). */
  stavesFixed(): boolean;
  /** The definition at a measure with the encoding's clefs and music there. */
  columnAt(measure: number, def: RowColumn["def"]): RowColumn;
  /** The measure selected on the page, which the row shows too; null for
      none. */
  selectedMeasure?(): number | null;
  /** The measures on the page in view: from, and up to but excluding, to. */
  pageMeasures?(): [number, number];
  /** Whether the names of the staves are shown beside the score. */
  names?(): boolean;
}

export class ScoreSurface {
  readonly #editor: SetupEditor;
  readonly #defs: () => DefinitionStarts;
  readonly #host: ScoreSurfaceHost;

  /** Where the signs stand; null before the first rendering. */
  geometry = $state.raw<SurfaceGeometry | null>(null);
  /** The staves selected, by the staff itself. */
  readonly selected = new SvelteSet<StaffModel>();
  // The staff a range is selected from.
  #anchor: StaffModel | null = null;
  choice = $state.raw<Choice | null>(null);
  /** The choices were opened with the keyboard, which then goes on in them. */
  byKeyboard = $state(false);
  #focused = $state<string>(cellOf("name", 0));
  /** The place that takes the Tab key; the arrow keys go on from it. Where the
      names are not shown, a staff's number stands for its name; where the place
      is gone or hidden, the first staff's name takes it. */
  get focused(): string {
    return this.#tabStop;
  }
  set focused(cell: string) {
    this.#focused = cell;
  }
  #names = $derived.by(() => this.#host.names?.() ?? true);
  #tabStop = $derived.by((): string => {
    const drawn = this.geometry?.staves.map((s) => s.staff) ?? [];
    const [kind, at, measure] = this.#focused.split(":");
    const there =
      kind === "group"
        ? this.#model.groups.some((g) => groupCell(g) === this.#focused)
        : drawn.includes(Number(at)) &&
          (measure === undefined || this.measures.includes(Number(measure)));
    const cell = there ? this.#focused : cellOf("name", drawn[0] ?? 0);
    return this.#names ? cell : cell.replace("name", "staff");
  });
  /** How far the page and the score are moved up, in CSS pixels, so that what is
      open stays in view above the sheet of its choices. */
  lift = $state(0);
  /** The end of a group is being dragged; the undo history waits for its end. */
  dragging = $state(false);
  // A measure whose change was set back, in view until its choices are closed.
  #setBack = $state<number | null>(null);
  // Staves whose name still proposes the clef.
  readonly #fresh = new WeakSet<StaffModel>();

  constructor(
    editor: SetupEditor,
    defs: () => DefinitionStarts,
    host: ScoreSurfaceHost,
  ) {
    this.#editor = editor;
    this.#defs = defs;
    this.#host = host;
    // The signs are measured after each rendering and at each size.
    $effect(() => {
      void [editor.preview.previewSvg, editor.preview.previewSize];
      const { sheetEl } = editor.preview;
      if (sheetEl) void tick().then(() => this.#measure());
    });
    // What was removed is neither selected nor open.
    $effect(() => {
      const { staves, groups } = editor.model;
      const { measures } = this;
      untrack(() => {
        for (const staff of this.selected)
          if (!staves.includes(staff)) this.selected.delete(staff);
        const open = this.choice;
        if (!open) return;
        const gone =
          "staff" in open
            ? !staves.includes(open.staff)
            : open.kind === "group"
              ? !groups.includes(open.group)
              : open.kind === "join"
                ? open.to >= staves.length
                : open.kind === "measure" && !measures.includes(open.measure);
        if (gone) this.choice = null;
      });
    });
  }

  get #model() {
    return this.#editor.model;
  }

  // ------------------------------------------------------------ the row
  /** The movement's first measure. */
  opening = $derived.by(() => {
    const defs = this.#defs();
    return defs.movements[defs.inForm]?.measure ?? 0;
  });
  /** The measure selected on the page; null for none. */
  selectedMeasure = $derived.by(() => this.#host.selectedMeasure?.() ?? null);
  /** The measure of the row to bring into view beside the page: the selected
      one, else the first on the page, else the one whose key and time signature
      are in force there. */
  measureInView = $derived.by((): number => {
    const { selectedMeasure, measures } = this;
    const [from, to] = this.#host.pageMeasures?.() ?? [0, 0];
    return (
      selectedMeasure ??
      measures.find((m) => m >= from && m < to) ??
      measures.findLast((m) => m < from) ??
      this.opening
    );
  });
  /** The measures of the row, in score order: the opening, those with a change
      and the one selected on the page. */
  measures = $derived.by((): number[] => {
    const defs = this.#defs();
    const changes = defs.changes
      .filter((c) => c.movement === defs.inForm)
      .map((c) => c.measure);
    const shown = [this.selectedMeasure, this.#setBack].filter(
      (m) => m !== null && defs.movementAt(m) === defs.inForm,
    ) as number[];
    return [...new Set([this.opening, ...changes, ...shown])].sort(
      (a, b) => a - b,
    );
  });
  /** The row as a score to render; null while the groups are invalid. */
  mei = $derived.by((): string | null => {
    const headXml = this.#host.headXml();
    const defs = this.#defs();
    if (headXml === null || !defs.movements.length) return null;
    const columns: RowColumn[] = [];
    for (const measure of this.measures) {
      const inForce = defs.defAt(measure);
      if (!inForce) return null;
      columns.push(
        this.#host.columnAt(
          measure,
          withoutNames(withoutStaves(inForce, this.#model.hiddenStaves)),
        ),
      );
    }
    return scoreRowMei(headXml, columns);
  });

  #measure() {
    const { preview } = this.#editor;
    const svg = preview.sheetEl?.querySelector("svg");
    const lines = preview.staffLines();
    const spacers = [
      ...(svg?.querySelectorAll<SVGGElement>(
        `g.staff[id^="${SPACER_PREFIX}"]`,
      ) ?? []),
    ];
    const { measures } = this;
    // A rendering made before a measure came or went is measured anew after the
    // next one.
    if (!svg || !lines.length || spacers.length !== measures.length) return;
    // Out of view it has no size.
    if (!svg.getBoundingClientRect().width) return;
    // The line at the system's left end stops at the last staff.
    const left = svg.querySelector("g.system > path");
    const lowest = [...preview.staffEls().at(-1)!.children]
      .filter((c) => c.tagName === "path")
      .at(-1);
    const y = /^M\S+ (\S+)/.exec(lowest?.getAttribute("d") ?? "")?.[1];
    if (left && y)
      left.setAttribute(
        "d",
        left.getAttribute("d")!.replace(/(L\S+ )\S+$/, `$1${y}`),
      );
    const box = svg.getBoundingClientRect();
    const extent = (el: Element | null | undefined): Extent => {
      const r = el?.getBoundingClientRect();
      return r
        ? { left: r.left - box.left, right: r.right - box.left }
        : { left: 0, right: 0 };
    };
    const linesOf = (staff: Element) =>
      extent([...staff.children].find((c) => c.tagName === "path"));
    const middle = (a: number, b: number) => (a + b) / 2;
    const columns = spacers.map((staff, i): ColumnPlace => {
      const key = extent(staff.querySelector(".keySig"));
      const time = extent(staff.querySelector(".meterSig"));
      const own = linesOf(staff);
      const between = middle(key.right, time.left);
      return {
        measure: measures[i],
        label: this.#defs().placeAt(measures[i])?.label ?? "",
        extent: own,
        key: {
          left: i
            ? own.left + 2
            : middle(extent(staff.querySelector(".clef")).right, key.left),
          right: between,
        },
        time: { left: between, right: time.right + 2 },
      };
    });
    const start = columns[0].extent.left;
    const tops = lines.map((l) => ({
      top: l.top - box.top,
      bottom: l.bottom - box.top,
    }));
    // The spacer's barlines begin with the stroke of its first line, which lies
    // half above it.
    const spacer = preview.spacerTop();
    const height = (spacer === null ? box.bottom : spacer - 1) - box.top;
    // A staff of one line has the height of its neighbours' bands.
    const centres = tops.map((l) => middle(l.top, l.bottom));
    const pitch =
      centres.length > 1
        ? (centres.at(-1)! - centres[0]) / (centres.length - 1)
        : Math.max(40, 2 * (tops[0].bottom - tops[0].top));
    this.geometry = {
      staves: tops.map((l, i) => ({
        staff: preview.drawn[i] ?? i,
        ...l,
        from: i ? middle(centres[i - 1], centres[i]) : centres[0] - pitch / 2,
        to:
          i < centres.length - 1
            ? middle(centres[i], centres[i + 1])
            : centres[i] + pitch / 2,
      })),
      columns,
      clef: { left: start - 10, right: columns[0].key.left },
      start,
      width: columns.at(-1)!.extent.right,
      height,
    };
  }

  // ------------------------------------------------------------ selecting
  indexOf = (staff: StaffModel) => this.#model.staves.indexOf(staff);
  /** The places (0-based) of the staves selected, from the top. */
  places = $derived.by(() =>
    this.#model.staves.flatMap((staff, i) =>
      this.selected.has(staff) ? [i] : [],
    ),
  );

  select(from: number, to = from) {
    const [a, b] = from < to ? [from, to] : [to, from];
    this.selected.clear();
    this.#model.staves
      .slice(a, b + 1)
      .forEach((staff) => this.selected.add(staff));
    this.#anchor = this.#model.staves[from] ?? null;
  }
  /** Select up to staff `i` from the one selected before. */
  extendTo(i: number) {
    const from = this.#anchor ? this.indexOf(this.#anchor) : -1;
    this.select(from < 0 ? i : from, i);
  }

  /** Leaves what is open for `next`: a field that is being typed in is left before
      it goes, so its text is a step of the undo history, and a name is entered. */
  #leave(next: Choice | null) {
    const open = this.choice;
    if (!open) return;
    const { activeElement } = document;
    if (activeElement instanceof HTMLInputElement) activeElement.blur();
    if (open.kind !== "name") return;
    if (next?.kind !== "name" || next.staff !== open.staff)
      this.#nameEntered(open.staff);
  }
  open(choice: Choice, keyboard = false) {
    this.#leave(choice);
    if (choice.kind === "name") this.#propose(choice.staff);
    if (!("measure" in choice && choice.measure === this.#setBack))
      this.#setBack = null;
    this.choice = choice;
    this.byKeyboard = keyboard;
    if ("staff" in choice && !("heading" in choice && choice.heading)) {
      const i = this.indexOf(choice.staff);
      if (this.selected.size < 2 || !this.selected.has(choice.staff))
        this.select(i);
    } else this.selected.clear();
    const cell = this.cellOfChoice(choice);
    if (cell && choice.kind !== "add" && choice.kind !== "measure")
      this.focused = cell;
  }
  /** Whether `staff` has a key or time signature of its own at `measure`, set
      there or in force since before. */
  hasOwn(kind: "key" | "time", staff: StaffModel, measure: number): boolean {
    if (measure === this.opening)
      return (kind === "key" ? staff.keysig : staff.meter) !== undefined;
    const defs = this.#defs();
    const own = defs.changeAt(measure)?.own;
    const n = this.indexOf(staff) + 1;
    if (kind === "key" && isPercussion(staff)) {
      // It holds until it is set again.
      const key = defs.inForceAt(measure).staffKeys?.[n] ?? staff.keysig ?? "0";
      return key !== "0";
    }
    if (kind === "key")
      return (staff.keysig ?? own?.staffKeys?.[n]) !== undefined;
    const inForce = defs.inForceAt(measure).staffMeters;
    return (own?.staffMeters?.[n] ?? inForce?.[n]) !== undefined;
  }
  /** Open the key or time signature of staff `i` at `measure`: for all staves,
      unless the staff has one of its own or several are selected. The key of a
      percussion staff is always its own. A hidden staff is shown again. */
  openSign(kind: "key" | "time", i: number, measure: number, keyboard = false) {
    if (this.#model.hiddenStaves.includes(i)) this.#model.toggleStaff(i);
    const staff = this.#model.staves[i];
    const several = this.selected.size > 1 && this.selected.has(staff);
    // The signature of the only staff is the score's.
    const single =
      (kind === "key" && isPercussion(staff)) ||
      (this.#model.staves.length > 1 &&
        (several || this.hasOwn(kind, staff, measure)));
    this.open(
      { kind, staff, measure, scope: single ? "staves" : "all" },
      keyboard,
    );
  }
  /** Open the key or time signature at `measure` for all staves. */
  openHeading(kind: "key" | "time", measure: number, keyboard = false) {
    const { staves, hiddenStaves } = this.#model;
    const shown = staves.filter((_, i) => !hiddenStaves.includes(i));
    // One that follows the score, whose own would be dropped.
    const staff =
      shown.find((s) => !unpitched(s) && !this.hasOwn(kind, s, measure)) ??
      shown[0];
    this.open({ kind, staff, measure, scope: "all", heading: true }, keyboard);
  }
  close() {
    this.#leave(null);
    this.choice = null;
    this.#setBack = null;
    this.selected.clear();
  }

  /** The place `choice` is about; null for staves that are being joined. */
  cellOfChoice(choice: Choice): string | null {
    if (choice.kind === "join") return null;
    if (choice.kind === "add") return "add";
    if (choice.kind === "measure") return `measure:${choice.measure}`;
    if (choice.kind === "group") return groupCell(choice.group);
    const i = this.indexOf(choice.staff);
    return choice.kind === "key" || choice.kind === "time"
      ? cellOf(choice.kind, i, choice.measure)
      : cellOf(choice.kind, i);
  }

  /** The place `dx` signs to the right and `dy` staves below `cell`. */
  next(cell: string, dx: number, dy: number): string {
    const [kind, at, measure] = cell.split(":");
    const drawn = this.geometry?.staves.map((s) => s.staff) ?? [];
    const { ordered } = this.#model;
    if (kind === "group") {
      const k = ordered.findIndex((g) => groupCell(g) === cell);
      const group = ordered[k];
      if (!group) return cellOf("name", drawn[0] ?? 0);
      return dy
        ? groupCell(ordered[k + dy] ?? group)
        : cellOf(dx > 0 ? "clef" : "name", group.start - 1);
    }
    const i = Number(at);
    const columns = [
      "staff",
      ...(this.#names ? ["name"] : []),
      "clef",
      ...this.measures.flatMap((m) => [`key:${m}`, `time:${m}`]),
    ];
    const column = columns.indexOf(measure ? `${kind}:${measure}` : kind);
    const group =
      (dx > 0 && kind === (this.#names ? "name" : "staff")) ||
      (dx < 0 && kind === "clef")
        ? ordered.findLast((g) => g.start <= i + 1 && i < g.end)
        : null;
    if (group) return groupCell(group);
    const to = columns[Math.max(0, Math.min(columns.length - 1, column + dx))];
    const row = Math.max(0, Math.min(drawn.length - 1, drawn.indexOf(i) + dy));
    const [name, m] = to.split(":");
    return `${name}:${drawn[row]}${m ? `:${m}` : ""}`;
  }

  // ------------------------------------------------------------ the signs
  /** The staves a choice opened on `staff` is made for: those selected with
      it, else the staff alone. */
  #targets = (staff: StaffModel): StaffModel[] =>
    this.selected.size > 1 && this.selected.has(staff)
      ? this.places.map((i) => this.#model.staves[i])
      : [staff];

  setClef(staff: StaffModel, clef: string) {
    for (const s of this.#targets(staff)) {
      this.#setClef(s, clef);
      this.#fresh.delete(s);
    }
  }
  /** The keys the changes set for the staff go as that of the opening does: all of
      them where it becomes a percussion or tablature staff; where it no longer is a
      percussion staff those that say it has none. */
  #setClef(staff: StaffModel, clef: string) {
    const was = staff.clefShape;
    this.#model.setClef(staff, clef);
    if (staff.clefShape === was) return;
    const n = this.indexOf(staff) + 1;
    if (unpitched(staff)) this.#defs().dropStaffKeys(n, false);
    else if (was === "perc") this.#defs().dropStaffKeys(n, true);
  }
  setLines(staff: StaffModel, lines: number) {
    for (const s of this.#targets(staff)) {
      s.lines = lines;
      // An unpitched clef stays centred on the lines the staff has.
      if (unpitched(s)) s.clefLine = Math.ceil(lines / 2);
    }
  }

  /** Set the key signature as staff `staff` is written in it. For all staves
      it is the score's key, which each follows by its transposition; another
      with a key of its own keeps it, and a percussion staff follows none. Of
      several staves only those are set that are percussion as `staff` is, or
      not. */
  setKey(
    staff: StaffModel,
    measure: number,
    written: string,
    scope: SignScope,
  ) {
    const model = this.#model;
    const n = this.indexOf(staff) + 1;
    const concert = concertKeysigs(written, transOf(staff))[0] ?? written;
    const percussion = isPercussion(staff);
    const single = this.#targets(staff).filter(
      (s) => !isTablature(s) && isPercussion(s) === percussion,
    );
    if (measure === this.opening) {
      if (scope === "all") {
        if (!percussion) delete staff.keysig;
        model.keysig = concert;
      } else for (const s of single) s.keysig = written;
      for (const s of model.staves) settleKey(model.keysig, s);
      return;
    }
    this.#change(measure, (fields) => {
      if (scope === "all") {
        fields.keysig = concert;
        // It may have one of its own from the opening.
        if (!percussion)
          fields.setStaffKey(
            n,
            written === fields.followedKey(n) ? undefined : written,
          );
        return;
      }
      for (const s of single) {
        const k = this.indexOf(s) + 1;
        fields.setStaffKey(
          k,
          written === fields.followedKey(k) ? undefined : written,
        );
      }
    });
  }
  /** Set the time signature for all staves or for single ones. */
  setTime(
    staff: StaffModel,
    measure: number,
    time: TimeSignature,
    scope: SignScope,
  ) {
    const model = this.#model;
    const n = this.indexOf(staff) + 1;
    if (measure === this.opening) {
      if (scope === "all") {
        staff.meter = undefined;
        model.setTime(time);
      } else for (const s of this.#targets(staff)) s.meter = { ...time };
      model.settleTimes();
      return;
    }
    this.#change(measure, (fields) => {
      if (scope === "all") {
        fields.setStaffTime(n, undefined);
        fields.setTime(time);
        if (!sameTime(time, fields.followedTime(n)))
          fields.setStaffTime(n, { ...time });
        return;
      }
      for (const s of this.#targets(staff)) {
        const k = this.indexOf(s) + 1;
        fields.setStaffTime(
          k,
          sameTime(time, fields.followedTime(k)) ? undefined : { ...time },
        );
      }
    });
  }
  /** Edit the change at `measure`, which is made where there is none and goes
      once it changes nothing. */
  #change(
    measure: number,
    edit: (fields: ReturnType<DefinitionStarts["fieldsAt"]>) => void,
  ) {
    const defs = this.#defs();
    if (!defs.changeAt(measure)) defs.add(measure);
    edit(defs.fieldsAt(measure));
    const change = defs.changeAt(measure);
    if (!change || !changesNothing(change)) return;
    this.#setBack = measure;
    defs.remove(measure);
  }
  /** Remove the change at `measure`. */
  removeChange(measure: number) {
    this.close();
    this.#defs().remove(measure);
  }
  /** The measure with the number `label` in the movement; undefined for none. */
  measureNamed(label: string): DefinitionPlace | undefined {
    const defs = this.#defs();
    const to = defs.movements[defs.inForm + 1]?.measure ?? Infinity;
    for (let m = this.opening; m < to; m++) {
      const place = defs.placeAt(m);
      if (!place || place.label === label.trim()) return place;
    }
    return undefined;
  }

  // ------------------------------------------------------------ names
  /** Lets the name of a staff that has none yet propose its clef, where the
      staves are entered by hand and it is not the lower staff of an instrument. */
  #propose(staff: StaffModel) {
    const i = this.indexOf(staff);
    if (
      this.restaffable &&
      !staff.label.trim() &&
      !staff.source &&
      clefOption(staff)?.value === "G2" &&
      !this.#model.groups.some(
        (g) => g.oneInstrument && g.start <= i && i < g.end,
      )
    )
      this.#fresh.add(staff);
  }
  /** The name of a staff as it is typed. It sets the transposition as in every
      form, and the clef of a staff just added. */
  typeName(staff: StaffModel, name: string) {
    staff.label = name;
    if (this.#fresh.has(staff)) this.#setClef(staff, clefOfName(name));
    this.#model.pitch.fillFromLabel(staff);
  }
  /** The name is entered: a staff just added whose instrument has two staves gets
      the second, joined with a brace. */
  #nameEntered(staff: StaffModel) {
    if (!this.#fresh.has(staff) || !staff.label.trim()) return;
    this.#fresh.delete(staff);
    const i = this.indexOf(staff);
    const { staves, groups } = this.#model;
    if (
      !isGrandStaffName(staff.label) ||
      staves.length >= MAX_STAVES ||
      groups.some((g) => g.start <= i + 1 && i < g.end)
    )
      return;
    const lower = plainStaff();
    this.#model.setClef(lower, "F4");
    this.#editor.staffList.addStaff(lower, i + 1);
    this.#model.groups = [
      ...this.#model.groups,
      newGroup(i + 1, i + 2, "brace", this.#model.staves),
    ];
  }
  /** Go on from the name of `staff` to the next one that is printed; behind the
      last to a staff added there. */
  nextName(staff: StaffModel) {
    this.#nameEntered(staff);
    const { staves, groups, hiddenStaves } = this.#model;
    const lower = (i: number) =>
      groups.some((g) => g.oneInstrument && g.start <= i && i < g.end);
    const i = this.indexOf(staff);
    const next = staves.findIndex(
      (_, k) => k > i && !lower(k) && !hiddenStaves.includes(k),
    );
    if (next >= 0) this.open({ kind: "name", staff: staves[next] }, true);
    else if (this.#host.stavesFixed() || staves.length >= MAX_STAVES)
      this.close();
    else this.addStaff(staves.length, true);
  }

  // ------------------------------------------------------------ the staves
  /** Whether staves can be added, moved and removed. */
  restaffable = $derived.by(
    () => this.#host.canEdit() && !this.#host.stavesFixed(),
  );
  canAdd = $derived.by(
    () => this.restaffable && this.#model.staves.length < MAX_STAVES,
  );

  /** Add a staff at `place` and open its name. */
  addStaff(place: number, keyboard = false) {
    if (!this.canAdd) return;
    this.#editor.staffList.addStaff(plainStaff(), place);
    this.open({ kind: "name", staff: this.#model.staves[place] }, keyboard);
  }
  moveStaff(i: number, dir: -1 | 1) {
    if (this.restaffable) this.#editor.staffList.moveStaff(i, i + dir);
  }
  /** Remove the staves at `places`, but the last one left. */
  removeStaves(places: number[]) {
    if (!this.restaffable || places.length >= this.#model.staves.length) return;
    this.close();
    for (const i of [...places].sort((a, b) => b - a))
      this.#editor.staffList.removeStaff(i);
  }
  hideStaves(places: number[]) {
    this.close();
    const { hiddenStaves } = this.#model;
    for (const i of places)
      if (!hiddenStaves.includes(i)) this.#model.toggleStaff(i);
  }

  // ------------------------------------------------------------ the groups
  /** Why staves `from` to `to` (0-based) cannot be joined; null when they can. */
  joinProblem(from: number, to: number): string | null {
    if (from >= to) return "A group joins two staves or more.";
    const { groups } = this.#model;
    if (groups.some((g) => g.start === from + 1 && g.end === to + 1))
      return "These staves are joined already.";
    return spanProblem(groups, from + 1, to + 1);
  }
  join(from: number, to: number, symbol: "brace" | "bracket") {
    if (this.joinProblem(from, to)) return;
    const model = this.#model;
    model.groups = [
      ...model.groups,
      newGroup(from + 1, to + 1, symbol, model.staves),
    ];
    this.open(
      { kind: "group", group: model.groups[model.groups.length - 1] },
      this.byKeyboard,
    );
  }
  removeGroup(group: StaffGroupModel) {
    this.close();
    this.#model.groups = this.#model.groups.filter((g) => g !== group);
  }
}
