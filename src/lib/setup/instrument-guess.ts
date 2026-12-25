// What the name of a staff just added says about its clef: a proposal, which
// a clef chosen by hand replaces.

/** The names of instruments that do not open in the treble clef, by the clef
    (CLEF_OPTIONS, staff-edit.ts), in German, Italian, French and English. The
    first that matches counts. */
const CLEFS: [string, RegExp][] = [
  [
    "perc",
    /(trommel|becken|triangel|tamburin|tambourin|\bdrums?\b|cymbal|triangle|triangolo|piatti|tamburo|gran cassa|grosse caisse|schlagzeug|percussion)/,
  ],
  // Before the basses: a bass clarinet and a basset horn are written in treble.
  ["G2", /(klarinett|clarinet|bassetthorn|corno di bassetto|basset horn)/],
  ["C3", /(\bviole?\b|\bviola\b|bratsche|\baltos?\b(?!.*(sax|fl)))/],
  [
    "F4",
    /(fagott|bassoon|\bbassons?\b|posaun|trombon|tuba|cello|celli|kontrabass|contrabass|double bass|contrebasse|pauke|timpani|timbales|\bbass(o|i|es)?\b|continuo)/,
  ],
];

const plain = (name: string) =>
  name
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

/** The clef a staff named `name` most likely opens with. */
export function clefOfName(name: string): string {
  const text = plain(name);
  return CLEFS.find(([, words]) => words.test(text))?.[0] ?? "G2";
}

/** Whether `name` is that of an instrument written on two staves, treble and
    bass. */
export const isGrandStaffName = (name: string): boolean =>
  /^(klavier|piano(forte)?|fortepiano|cembalo|clavicembalo|harpsichord|clavecin|harfe|harp|arpa|harpe|celesta|harmonium)\b/.test(
    plain(name),
  );
