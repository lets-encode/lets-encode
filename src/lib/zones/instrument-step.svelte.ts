// The instruments step of the staff naming:
// the pages as the step reads them, the instruments some staff box shows,
// the first system where the instruments are defined, the step's edits as
// undoable steps, and the names read from the printed labels when a part of
// the step first opens for the claim holder.

import type { LayoutGroup } from "../omr-layout.ts";
import {
  assignUnit,
  mergeInstrument,
  firstNamingSystem,
  dropParts,
  inSystem,
  nameUnit,
  namingProblem,
  namingUnits,
  pruneInstruments,
  suggestFirstSystem,
  suggestFromList,
  unitBoxes,
  unitName,
  type DoubleNaming,
  type NamingUnit,
} from "../instrument-naming.ts";
import { readStaffLabels } from "../ocr.ts";
import { toPageModels } from "./edit-pages.ts";
import type { UnitWork } from "../editor-units.ts";
import type { CorrectorInput, CorrectorServices } from "./host.ts";
import type { ZonePages } from "./zone-pages.svelte.ts";

export interface InstrumentStepHost {
  model: ZonePages;
  runner: UnitWork;
  omr(): boolean;
  /** The task names the instruments. */
  naming(): boolean;
  layoutStep(): number;
  canEdit(): boolean;
  taskId(): string;
  data(): CorrectorInput | null;
  /** The network work; null while it is not available. */
  services(): CorrectorServices | null;
  /** Record the change as one undoable step. */
  commit(): void;
}

export class InstrumentStep {
  // The printed labels OCR read in this session, by page (unitBoxes order).
  printedLabels = $state<string[][][]>([]);
  #prefilledFor = $state<string | null>(null);
  #host: InstrumentStepHost;

  constructor(host: InstrumentStepHost) {
    this.#host = host;
    // When a part of the instruments step first opens for the claim holder, its
    // staves nobody has named yet are named from what is printed in front of
    // them (OCR, in the browser): in the first system as new instruments with
    // their parts (suggestFirstSystem), in the other systems from the
    // instruments so far and the systems before them (followSystems). One
    // undoable step.
    $effect(() => {
      const key = `${this.#host.taskId()}:${this.#host.model.named.fixed}`;
      if (
        this.#host.naming() &&
        this.#host.layoutStep() === 4 &&
        this.#host.canEdit() &&
        !this.#host.runner.busy &&
        this.#prefilledFor !== key
      ) {
        this.#prefilledFor = key;
        this.prefillNames();
      }
    });
  }

  #toPageModels = () => toPageModels(this.#host.model.pages, this.#host.omr());

  // The pages as the instruments step reads them; empty outside it.
  namingModels = $derived.by(() =>
    this.#host.naming() ? this.#toPageModels() : [],
  );
  // The instruments with only those some staff box shows. `named` keeps
  // every instrument named in the session, so an undo can return to one.
  shownNamed = $derived.by(() =>
    this.#host.naming()
      ? pruneInstruments(this.#host.model.named, this.namingModels)
      : this.#host.model.named,
  );

  // The first system with staves, where the instruments are defined.
  firstSystem = $derived.by(() =>
    this.#host.naming() ? firstNamingSystem(this.namingModels) : null,
  );
  // Why the first system's instruments cannot be confirmed yet.
  firstBlock = $derived.by(() =>
    this.#host.naming()
      ? namingProblem(this.shownNamed, this.namingModels, (u) =>
          inSystem(this.firstSystem, u),
        )
      : null,
  );

  // Give a unit's boxes the score staves a naming returned; `byPlace` when
  // the name follows from the unit's place only (StaffBox).
  #setStaves(
    unit: NamingUnit,
    staves: (string | undefined)[],
    byPlace = false,
  ) {
    unit.staves.forEach((k, j) => {
      const staff = this.#host.model.pages[unit.page].staves[k];
      if (staves[j]) staff.staff = staves[j];
      else delete staff.staff;
      if (byPlace) staff.byPlace = true;
      else delete staff.byPlace;
    });
  }

  // Name a unit by instrument name and parts; an instrument added after the
  // first system's instruments were confirmed carries its page. A unit of
  // the first system named without parts takes the parts away from an
  // instrument no other unit there shows (dropParts).
  #applyName(unit: NamingUnit, name: string, parts: string, added?: number) {
    const m = this.#host.model;
    if (!parts.trim() && inSystem(this.firstSystem, unit)) {
      const d = dropParts(m.named, this.namingModels, unit, name, (u) =>
        inSystem(this.firstSystem, u),
      );
      if (d) {
        for (const pg of m.pages)
          for (const box of pg.staves) {
            const to = box.staff ? d.staves.get(box.staff) : undefined;
            if (to) box.staff = to;
          }
        m.named = d.named;
      }
    }
    const r = nameUnit(m.named, unit.staves.length, name, parts, added);
    this.#setStaves(unit, r.staves);
    m.named = r.named;
  }

  // Show an instrument of the list on a unit.
  #applyAssign(
    unit: NamingUnit,
    instrument: string,
    parts: number[],
    byPlace = false,
  ) {
    const m = this.#host.model;
    const r = assignUnit(m.named, unit.staves.length, instrument, parts);
    this.#setStaves(unit, r.staves, byPlace);
    m.named = r.named;
  }

  // Name the staves nobody named in the systems after the first from the
  // instruments named so far and the systems before them (suggestFromList),
  // once the first system's instruments are confirmed; with `below`, only in
  // the systems after that unit's. Returns how many units were named.
  #followSystems(below?: NamingUnit): number {
    if (!this.#host.model.named.fixed) return 0;
    const models = this.#toPageModels();
    const after = (u: NamingUnit) =>
      !below ||
      u.page > below.page ||
      (u.page === below.page && u.system > below.system);
    const suggestions = suggestFromList(
      models,
      this.#host.model.named,
      this.printedLabels,
    ).filter((s) => after(s.unit));
    for (const s of suggestions)
      this.#applyAssign(s.unit, s.instrument, s.parts, s.byPlace);
    return suggestions.length;
  }

  // The units named by their place only, which carry a warning.
  #byPlace = $derived.by(() =>
    namingUnits(this.namingModels).filter(
      (u) => this.namingModels[u.page].staves?.[u.staves[0]]?.byPlace,
    ),
  );
  /** How many names carry a warning. */
  marked = $derived(this.#byPlace.length);

  #confirm(unit: NamingUnit) {
    for (const k of unit.staves)
      delete this.#host.model.pages[unit.page].staves[k].byPlace;
  }

  // The instruments step's edits, each recorded as one step with the staves
  // it lets the systems below follow.
  readonly naming4 = {
    define: (unit: NamingUnit, name: string, parts: string, added?: number) => {
      this.#applyName(unit, name, parts, added);
      this.#followSystems(unit);
      this.#host.commit();
    },
    assign: (unit: NamingUnit, instrument: string, parts: number[]) => {
      this.#applyAssign(unit, instrument, parts);
      this.#followSystems(unit);
      this.#host.commit();
    },
    // The name a unit has by its place is right.
    confirm: (unit: NamingUnit) => {
      this.#confirm(unit);
      this.#host.commit();
    },
    // All of them are; a unit without a name stays as it is.
    confirmAll: () => {
      const { named } = this.#host.model;
      for (const unit of this.#byPlace)
        if (unitName(named, this.namingModels[unit.page], unit))
          this.#confirm(unit);
      this.#host.commit();
    },
    abbr: (id: string, abbr: string) => {
      const m = this.#host.model;
      m.named = {
        ...m.named,
        instruments: m.named.instruments.map((i) =>
          i.id === id ? { ...i, abbr: abbr.trim() } : i,
        ),
      };
      this.#host.commit();
    },
    groups: (groups: LayoutGroup[]) => {
      const m = this.#host.model;
      m.named = { ...m.named, groups };
      this.#host.commit();
    },
    fix: (fixed: boolean) => {
      const m = this.#host.model;
      m.named = { ...m.named, fixed };
      this.#host.commit();
    },
    // An instrument named a second time becomes a part of the one it looks
    // like: every box showing one of its staves shows the staff that
    // replaces it. One undoable step.
    merge: (double: DoubleNaming) => {
      const m = this.#host.model;
      const r = mergeInstrument(m.named, double);
      if (!r) return;
      for (const pg of m.pages)
        for (const box of pg.staves) {
          const to = box.staff ? r.staves.get(box.staff) : undefined;
          if (to) box.staff = to;
        }
      m.named = r.named;
      this.#host.commit();
    },
  };

  async prefillNames() {
    const services = this.#host.services();
    if (!services || !this.#host.data()) return;
    const m = this.#host.model;
    const runner = this.#host.runner;
    const models = this.#toPageModels();
    const first = firstNamingSystem(models);
    const open = [
      ...new Set(
        namingUnits(models)
          .filter((u) => m.named.fixed !== inSystem(first, u))
          .filter((u) => !unitName(m.named, models[u.page], u))
          .map((u) => u.page),
      ),
    ];
    if (!open.length) return;
    await runner.run(async () => {
      try {
        const labels: string[][][] = models.map(() => []);
        // Pages whose image could not be read, 1-based.
        const unread: number[] = [];
        for (const p of open) {
          runner.log.step(
            `Reading the instrument names on page ${p + 1} of ${m.pages.length}`,
          );
          const image = await services.pageImage(m.pages[p].image);
          if (!image) {
            runner.log.detail("The page image could not be read.");
            unread.push(p + 1);
            continue;
          }
          // Once the instruments are fixed, a label is only compared with
          // their names.
          labels[p] = await readStaffLabels(
            image,
            unitBoxes(models)[p],
            m.named.fixed,
          );
        }
        this.printedLabels = models.map((_, p) =>
          labels[p].length ? labels[p] : (this.printedLabels[p] ?? []),
        );
        if (unread.length === open.length)
          return {
            error:
              "The instrument names could not be read from the page images. Enter them by hand.",
          };
        let count = 0;
        if (!m.named.fixed) {
          for (const s of suggestFirstSystem(
            models,
            m.named,
            this.printedLabels,
          )) {
            this.#applyName(s.unit, s.name, s.parts);
            count++;
          }
        }
        count += this.#followSystems();
        if (count) this.#host.commit();
        const byPlace = this.marked;
        const summary = !count
          ? "No staff was named automatically. Name the staves by hand."
          : `${count} ${count === 1 ? "staff was" : "staves were"} named automatically. Check every name${byPlace ? `, first the ${byPlace} with a warning: ${byPlace === 1 ? "its" : "their"} printed name was not read` : ""}.`;
        return unread.length
          ? {
              ok: true,
              outcome: "partial" as const,
              message:
                unread.length === 1
                  ? `${summary} The image of page ${unread[0]} could not be read.`
                  : `${summary} The images of pages ${unread.join(", ")} could not be read.`,
            }
          : {
              ok: true,
              ...(byPlace || !count ? { outcome: "partial" as const } : {}),
              message: summary,
            };
      } catch (e) {
        console.error("Reading the instrument names failed:", e);
        return {
          error:
            "The instrument names could not be read from the pages. Enter them by hand.",
        };
      }
    });
  }
}
