// The staves of an uploaded encoding in the score definition task: the music of a
// measure, the staves of the encoding not used in the movement, and what the
// choice of staves changes.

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
  withClefsAt,
  type EncodingMovement,
  type StaffNeighbours,
} from "../encoding-movements.ts";
import {
  buildFacsimileMei,
  type ScoreDefModel,
  type StaffModel,
} from "../mei-facsimile.ts";
import type { DefinitionStarts } from "./definition-starts.svelte.ts";
import type { SetupInput } from "./host.ts";
import { MAX_STAVES } from "./score-def.ts";
import { measureOf, type RowColumn } from "./score-row.ts";
import type { SetupModel } from "./setup-model.svelte.ts";
import type { StaffListEditor } from "./staff-list.svelte.ts";

/** A staff of the encoding by its number and name. */
export const encodingStaffText = (n: number, label: string): string =>
  `Encoding staff ${n}${label ? ` · ${label}` : ""}`;

export interface EncodingStavesHost {
  data: () => SetupInput | null;
}

export class EncodingStaves {
  #model: SetupModel;
  #defs: DefinitionStarts;
  #list: StaffListEditor;
  #host: EncodingStavesHost;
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

  /** The definition in force at measure `at` of the movement with the clefs the
      encoding has there, and its music, for a row of the score; no music in a
      piece without an uploaded encoding. */
  columnAt(at: number, def: ScoreDefModel): RowColumn {
    const { movement } = this;
    const { placed } = this.#defs;
    const data = this.#host.data();
    if (!movement || !placed || !data) return { def, music: null };
    return {
      def: withClefsAt(placed, movement, at, def),
      music: measureOf(
        measurePreview(placed, movement, at, def, data.model.headXml),
      ),
    };
  }
}
