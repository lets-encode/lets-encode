// How the encoding alignment names the measures of a file with several
// movements, which often count their measures from 1 each.

import { labelRanges, type MeasureInfo } from "../encoding-align.ts";
import type { AlignedEncoding } from "../encoding-merge.ts";
import { movementStarts } from "../encoding-structure.ts";

/** Per measure of the file `upload`, its movement's name, or its number where
    it has none or one named before has the same; null in a file with one
    movement. */
export function movementNames(
  upload: string,
  file: MeasureInfo[],
): string[] | null {
  const starts = movementStarts(upload, file);
  if (starts.size < 2) return null;
  const names = new Set<string>();
  let name = "";
  return file.map((_, i) => {
    if (starts.has(i)) {
      const own = starts.get(i);
      name = own && !names.has(own) ? own : `Movement ${names.size + 1}`;
      names.add(name);
    }
    return name;
  });
}

/**
 * What tells the measures of the file that share their label apart, by
 * xml:id: the name of the movement where the label stands once in it, else
 * null. A label no other measure carries has no entry.
 */
export function sharedLabels(
  file: Pick<MeasureInfo, "id" | "label">[],
  movements: string[] | null,
): Map<string, string | null> {
  const count = (list: string[]) => {
    const seen = new Map<string, number>();
    for (const key of list) seen.set(key, (seen.get(key) ?? 0) + 1);
    return seen;
  };
  const inMovement = (i: number) => `${movements?.[i]}\n${file[i].label}`;
  const labels = count(file.map((m) => m.label));
  const own = count(file.map((_, i) => inMovement(i)));
  return new Map(
    file.flatMap((m, i): [string, string | null][] =>
      labels.get(m.label)! < 2
        ? []
        : [
            [
              m.id,
              movements && own.get(inMovement(i)) === 1 ? movements[i] : null,
            ],
          ],
    ),
  );
}

/**
 * Where the numbers of the pages and the file differ, in words; "" where they
 * are the same. A later movement that counts its measures anew, while the
 * pages count on, is named with the number it starts from.
 */
export function numberingText(
  {
    layout,
    file,
    alignment: { matches },
  }: Pick<AlignedEncoding, "layout" | "file" | "alignment">,
  movements: string[] | null,
): string {
  const placed = matches.flatMap((slot, i) =>
    slot?.part === 0 && file[slot.measure].label
      ? [{ i, m: slot.measure, movement: movements?.[slot.measure] ?? "" }]
      : [],
  );
  const behind = ({ i, m }: { i: number; m: number }) =>
    Number(layout[i].label) - Number(file[m].label);
  const anew: string[] = [];
  const counted = new Set<string>();
  for (const name of [...new Set(movements)].slice(1)) {
    const own = placed.filter(({ movement }) => movement === name);
    const by = own.length ? behind(own[0]) : 0;
    if (!(by > 0) || own.some((at) => behind(at) !== by)) continue;
    counted.add(name);
    anew.push(
      `${name} is numbered from ${file[movements!.indexOf(name)].label} in the encoding: ${labelRanges(
        layout,
        own.map(({ i }) => i),
      )}`,
    );
  }
  const differ = placed.filter(
    ({ i, m, movement }) =>
      !counted.has(movement) && layout[i].label !== file[m].label,
  );
  return [
    ...(differ.length
      ? [
          `Numbered differently: ${labelRanges(
            layout,
            differ.map(({ i }) => i),
          )}`,
        ]
      : []),
    ...anew,
  ].join(". ");
}
