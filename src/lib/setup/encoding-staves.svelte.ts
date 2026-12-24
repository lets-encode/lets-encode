// The check of an uploaded encoding's staves in the score definition task:
// the measure shown with its music, the staves of
// the encoding not used in the movement, what the choice of staves changes,
// and the staff picked in the preview on a phone.

import {
  leftOutText,
  staffProblems,
  type AlignmentProblem,
} from "../align/problems.ts";
import {
  lostGroups,
  measurePreview,
  mergeMovement,
  movedStaves,
  sourcesOf,
  staffKeyOf,
  takenBackPlace,
  type EncodingMovement,
  type StaffNeighbours,
} from "../encoding-movements.ts";
import { buildFacsimileMei, type StaffModel } from "../mei-facsimile.ts";
import type { DefinitionStarts } from "./definition-starts.svelte.ts";
import type { SetupInput } from "./host.ts";
import { MAX_STAVES, withoutNames, withoutStaves } from "./score-def.ts";
import type { SetupModel } from "./setup-model.svelte.ts";
import type { SetupPreview } from "./setup-preview.svelte.ts";
import type { StaffListEditor } from "./staff-list.svelte.ts";

/** A staff of the encoding by its number and name. */
export const encodingStaffText = (n: number, label: string): string =>
  `Encoding staff ${n}${label ? ` · ${label}` : ""}`;

export interface EncodingStavesHost {
  data: () => SetupInput | null;
  preview: () => Pick<SetupPreview, "pickedStaff">;
  /** Only the staff numbers stand before the staves in the preview, not their
      names. */
  unnamed: () => boolean;
  /** The measure to show in place of the one stepped to (`shown`), by its
      index; null for none. */
  at?: () => number | null;
}

export class EncodingStaves {
  #model: SetupModel;
  #defs: DefinitionStarts;
  #list: StaffListEditor;
  #host: EncodingStavesHost;
  /** The measure shown, by its index in the score. */
  shown = $state(0);
  /** The staff (0-based) picked in the preview; null for none. */
  get picked(): number | null {
    return this.#host.preview().pickedStaff;
  }
  set picked(i: number | null) {
    this.#host.preview().pickedStaff = i;
  }
  // Where the removed staves of the encoding stood, by the movement's first
  // measure and the staff's number.
  #stood = new Map<string, StaffNeighbours>();

  constructor(
    model: SetupModel,
    defs: DefinitionStarts,
    list: StaffListEditor,
    host: EncodingStavesHost,
  ) {
    this.#model = model;
    this.#defs = defs;
    this.#list = list;
    this.#host = host;
    list.onremove = (i) => {
      const { source } = model.staves[i];
      if (!source || !this.movement) return;
      const keys = model.staves.map(staffKeyOf);
      this.#stood.set(`${this.movement.from}:${source}`, {
        above: keys.slice(0, i).reverse(),
        below: keys.slice(i + 1),
      });
    };
    // The movement is merged once a drag has ended, not at each row it crosses.
    $effect(() => {
      const sources = this.#sources;
      if (this.#list.reorder.dragging === null) this.#settled = sources;
    });
  }

  /** The measure whose page and music are shown. */
  #at = $derived.by(() => this.#host.at?.() ?? this.shown);

  /** What the encoding has in the movement in the form; null in a piece
      without an uploaded encoding. */
  get movement(): EncodingMovement | null {
    return this.#defs.movement;
  }

  // As text, so what is merged from the sources follows them alone and not
  // every change of a name or clef.
  #sources = $derived.by(() => JSON.stringify(sourcesOf(this.#model.scoreDef)));
  // The sources what changes is counted for; null before the first count.
  #settled = $state.raw<string | null>(null);
  /** The staves (0-based) in another order than in the encoding. */
  moved = $derived(movedStaves(JSON.parse(this.#sources)));

  /** The encoding's staves in the movement that no staff takes its music
      from. */
  unused = $derived.by(() => {
    const used = JSON.parse(this.#sources) as (number | null)[];
    return (this.movement?.staves ?? []).filter(({ n }) => !used.includes(n));
  });

  /** Where the music of `staff` comes from. */
  sourceText = (staff: StaffModel): string =>
    staff.source
      ? encodingStaffText(
          staff.source,
          this.movement?.staves.find(({ n }) => n === staff.source)?.staff
            .label ?? "",
        )
      : "Empty · filled in the encoding task";

  /** Take staff `n` of the encoding back: to the place it was removed from,
      else below the last staff that stands before it in the encoding. */
  use(n: number) {
    const found = this.movement?.staves.find((staff) => staff.n === n);
    if (!found || this.#model.staves.length >= MAX_STAVES) return;
    const place = takenBackPlace(
      n,
      this.#model.staves,
      this.#stood.get(`${this.movement!.from}:${n}`),
    );
    this.#list.addStaff({ ...found.staff, source: n }, place);
  }

  /** Move the picked staff by one place. */
  movePicked(dir: -1 | 1) {
    if (this.picked === null) return;
    const to = this.picked + dir;
    if (to < 0 || to >= this.#model.staves.length) return;
    this.#list.moveStaff(this.picked, to);
    this.picked = to;
  }
  removePicked() {
    if (this.picked === null) return;
    this.#list.removeStaff(this.picked);
    this.picked = null;
  }

  // The score the movement is merged into to see what changes; its staves are
  // those of the sources, whatever its definition says.
  #score = $derived.by(() => {
    const data = this.#host.data();
    return data && this.#defs.placed
      ? buildFacsimileMei(data.model, { withBreaks: true })
      : null;
  });
  #merged = $derived.by(() =>
    this.#score && this.#defs.placed && this.movement && this.#settled
      ? mergeMovement(
          this.#score,
          this.#defs.placed,
          this.movement,
          JSON.parse(this.#settled),
        )
      : null,
  );

  /** What the choice of staves changes, a line each. */
  changes = $derived.by((): AlignmentProblem[] => {
    const merged = this.#merged;
    if (!merged || !this.movement) return [];
    const top = this.#model.staves.findIndex((staff) => staff.source);
    const { droppedEvents: dropped, droppedDefinitions: definitions } = merged;
    return [
      ...(dropped.length
        ? [
            {
              text: leftOutText(dropped),
              title:
                "They belong to a staff that is not used, or lead to a note of another movement.",
              measures: merged.changedAt.dropped,
            },
          ]
        : []),
      ...(definitions
        ? [
            {
              text: `${definitions} staff ${definitions === 1 ? "change" : "changes"} left out`,
              title:
                "Changes of clef, key, transposition, number of lines or name in the course of the movement, on staves of the encoding that are not used.",
              measures: [],
            },
          ]
        : []),
      ...staffProblems(
        {
          ...merged,
          droppedGroups: lostGroups(this.movement, this.#model.scoreDef),
        },
        this.#model.staves[top]?.label.trim() || `staff ${top + 1}`,
      ),
    ];
  });

  canStep = (dir: -1 | 1): boolean => {
    const { movement } = this;
    const to = this.shown + dir;
    return !!movement && to >= movement.from && to < movement.to;
  };
  step = (dir: -1 | 1) => {
    if (this.canStep(dir)) this.shown += dir;
  };

  /** The page and the zone of the measure shown; null in a piece without an
      uploaded encoding. */
  place = $derived.by(() => {
    if (!this.movement) return null;
    let zone = this.#at;
    const pages = this.#host.data()?.model.pages ?? [];
    for (const [page, { zones }] of pages.entries()) {
      if (zone < zones.length) return { page, zone };
      zone -= zones.length;
    }
    return null;
  });
  /** The number of the measure shown. */
  label = $derived.by(() => {
    const pages = this.#host.data()?.model.pages;
    return this.place && pages
      ? pages[this.place.page].zones[this.place.zone].label
      : "";
  });

  /** The measure shown with its music, without the staves hidden in the
      preview, as a score to render: null while a value is invalid, undefined in a piece without an uploaded encoding. */
  music = $derived.by((): string | null | undefined => {
    const { movement } = this;
    const { placed } = this.#defs;
    const data = this.#host.data();
    if (!movement || !placed || !data) return undefined;
    const inForce = this.#defs.defAt(this.#at);
    if (!inForce) return null;
    const def = withoutStaves(inForce, this.#model.hiddenStaves);
    const shown = this.#host.unnamed() ? withoutNames(def) : def;
    return measurePreview(
      placed,
      movement,
      this.#at,
      shown,
      data.model.headXml,
    );
  });
  /** The staves (0-based) without music in the measure shown. */
  empty = $derived(
    this.movement
      ? (JSON.parse(this.#sources) as (number | null)[]).flatMap((s, i) =>
          s === null ? [i] : [],
        )
      : [],
  );
}
