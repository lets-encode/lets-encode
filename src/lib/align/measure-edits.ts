// Dividing and merging the file's measures in the alignment: the change with
// its undo on the choices that name file measures, and the names of the
// measures that come of it.
//
// Pure functions: plain data and MEI text in, plain data out.

import type { AlignmentChoices, FileEdits } from "../encoding-align.ts";
import { applyMeasureEdits, type MeasureEdit } from "../encoding-measures.ts";

/** The choices that name file measures by xml:id. */
export interface MeasureChoices {
  fileEdits: FileEdits;
  passages: AlignmentChoices["passages"];
}

/** The passages with each measure `id` followed by `next`, in both times. */
const withNext = (
  passages: MeasureChoices["passages"],
  id: string,
  next: string,
) =>
  passages?.map(({ first, second }) => {
    const grow = (ids: string[]) =>
      ids.flatMap((m) => (m === id ? [m, next] : [m]));
    return { first: grow(first), second: grow(second) };
  });

/** The passages without the measure `id`. */
const withoutId = (passages: MeasureChoices["passages"], id: string) =>
  passages?.map(({ first, second }) => ({
    first: first.filter((m) => m !== id),
    second: second.filter((m) => m !== id),
  }));

/** The additions after `from` standing after `to` instead. */
const addedAfter = (added: FileEdits["added"], from: string, to: string) =>
  added.map((a) => (a.after === from ? { ...a, after: to } : a));

/** One measure `first` in place of it and `second`, which follows it. */
function asOne(
  { fileEdits, passages }: MeasureChoices,
  first: string,
  second: string,
): MeasureChoices {
  const { removed, added } = fileEdits;
  // The joined measure is out of the file only where both parts were.
  const both = removed.includes(first) && removed.includes(second);
  return {
    fileEdits: {
      ...fileEdits,
      removed: removed.filter((id) => id !== second && (both || id !== first)),
      added: addedAfter(added, second, first),
    },
    passages: withoutId(passages, second),
  };
}

/** The measure `first` as it and `second`, which follows it. */
function asTwo(
  { fileEdits, passages }: MeasureChoices,
  first: string,
  second: string,
): MeasureChoices {
  const { removed, added } = fileEdits;
  return {
    fileEdits: {
      ...fileEdits,
      removed: removed.flatMap((id) => (id === first ? [id, second] : [id])),
      added: addedAfter(added, first, second),
    },
    passages: withNext(passages, first, second),
  };
}

/** The choices after the further edits `edits`. */
export const withEdits = (
  choices: MeasureChoices,
  edits: MeasureEdit[],
): MeasureChoices =>
  edits.reduce((c, edit) => {
    const next =
      edit.kind === "divide"
        ? asTwo(c, edit.id, edit.newId)
        : asOne(c, edit.first, edit.second);
    const changed = [...(c.fileEdits.changed ?? []), edit];
    return { ...next, fileEdits: { ...next.fileEdits, changed } };
  }, choices);

/**
 * The choices without the edits `edits` of them, and without the later ones that
 * cannot be made any more; `upload` is the file with an xml:id on every
 * element.
 */
export function withoutEdits(
  choices: MeasureChoices,
  edits: MeasureEdit[],
  upload: string,
): MeasureChoices {
  const all = choices.fileEdits.changed ?? [];
  // No two divisions make, and no two merges take away, the same measure.
  const keyOf = (edit: MeasureEdit) =>
    `${edit.kind} ${edit.kind === "divide" ? edit.newId : edit.second}`;
  const gone = new Set(edits.map(keyOf));
  const { refused } = applyMeasureEdits(
    upload,
    all.filter((edit) => !gone.has(keyOf(edit))),
  );
  for (const { edit } of refused) gone.add(keyOf(edit));
  const undone = all
    .filter((edit) => gone.has(keyOf(edit)))
    .reduceRight(
      (c, edit) =>
        edit.kind === "divide"
          ? asOne(c, edit.id, edit.newId)
          : asTwo(c, edit.first, edit.second),
      choices,
    );
  const { changed: _, ...rest } = undone.fileEdits;
  const kept = all.filter((edit) => !gone.has(keyOf(edit)));
  return {
    ...undone,
    fileEdits: { ...rest, ...(kept.length ? { changed: kept } : {}) },
  };
}

/**
 * The name of a file measure after `edits`, `label` naming the file's own
 * measures: "12 (from beat 3)" for the later part of a divided one, counted in
 * the measure as the file has it, "12+13" for two merged.
 */
export function measureName(
  id: string,
  edits: MeasureEdit[],
  label: (id: string) => string,
): string {
  const parts = new Map<string, { of: string; beat: number }>();
  const joined = new Map<string, string[]>();
  for (const edit of edits)
    if (edit.kind === "divide") {
      const from = parts.get(edit.id) ?? { of: edit.id, beat: 1 };
      parts.set(edit.newId, { of: from.of, beat: from.beat + edit.beat - 1 });
    } else
      joined.set(edit.first, [...(joined.get(edit.first) ?? []), edit.second]);
  const rootOf = (m: string) => parts.get(m)?.of ?? m;
  const nameOf = (m: string): string => {
    const part = parts.get(m);
    const own = part ? `${nameOf(part.of)} (from beat ${part.beat})` : label(m);
    const others = (joined.get(m) ?? []).filter((n) => rootOf(n) !== rootOf(m));
    return [own, ...others.map(nameOf)].join("+");
  };
  return nameOf(id);
}
