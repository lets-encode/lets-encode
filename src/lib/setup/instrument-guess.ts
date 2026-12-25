// What the name of a staff says about its clef: a proposal for one just added,
// and for one read by OMR, which knows no percussion clef. A clef chosen by hand
// replaces it.

/** Percussion without pitch: each word of a name, or for `trommel` its end
    ("Basstrommel"). */
const PERCUSSION =
  /^(\w*trommeln?|becken|triangeln?|tamburine?|tambourine?|drums?|cymbals?|triangles?|triangol[oi]|piatt[io]|tambur[oi]|cassa|caisse|schlagzeug|percussion)$/;
/** What stands beside it: its size and kind, "und", numbers and short words. */
const BESIDE =
  /^(\w{1,2}|[ivx]+|\d+|und|and|gross\w*|klein\w*|gran|grande|petite|bass|side|snare|tenor|militar\w*|military|turk\w*|claire|set)$/;
/** Whether a name, as `plain` gives it, is that of percussion alone: no word of
    it can be that of another instrument ("Flöte und Triangel", "Trommelflöte"). */
function percussionAlone(text: string): boolean {
  const words = text.split(/[^a-z0-9]+/).filter(Boolean);
  return (
    words.some((word) => PERCUSSION.test(word)) &&
    words.every((word) => PERCUSSION.test(word) || BESIDE.test(word))
  );
}

/** The names of pitched instruments that do not open in the treble clef, by the
    clef (CLEF_OPTIONS, staff-edit.ts), in German, Italian, French and English.
    The first that matches counts. */
const CLEFS: [string, RegExp][] = [
  // Before the basses: a bass clarinet and a basset horn are written in treble.
  ["G2", /(klarinett|clarinet|bassetthorn|corno di bassetto|basset horn)/],
  ["C3", /(\bviole?\b|\bviola\b|bratsche|\baltos?\b(?!.*(sax|fl)))/],
  [
    "F4",
    /(fagott|bassoon|\bbassons?\b|posaun|trombon|tuba|cello|celli|kontrabass|contrabass|double bass|contrebasse|\bbass(o|i|es)?\b|continuo|pauke|kettle|timpani|tympani|timbales)/,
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
  if (percussionAlone(text)) return "perc";
  return CLEFS.find(([, words]) => words.test(text))?.[0] ?? "G2";
}

/** Whether `name` is that of an instrument written on two staves, treble and
    bass. */
export const isGrandStaffName = (name: string): boolean =>
  /^(klavier|piano(forte)?|fortepiano|cembalo|clavicembalo|harpsichord|clavecin|harfe|harp|arpa|harpe|celesta|harmonium)\b/.test(
    plain(name),
  );
