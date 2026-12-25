// The help of the score definition, shown by its toolbar's ? button.

import { mac, MOD, SHIFT, type HelpGroup } from "../zones/editor-help.ts";

const ALT = mac ? "⌥" : "Alt+";

/** What the help says depends on. */
export interface ScoreHelpState {
  canEdit: boolean;
  /** A touch screen. */
  coarse: boolean;
  /** The piece's staves come from the staff naming. */
  stavesFixed: boolean;
}

export function scoreHelp(s: ScoreHelpState): HelpGroup[] {
  const click = s.coarse ? "Tap" : "Click";
  const group = (title: string, lines: string[]): HelpGroup => ({
    title,
    lines: lines.map((line) => [line]),
  });
  return [
    ...(s.canEdit
      ? [
          group("In the score", [
            `${click} a name, a clef, a key or a time signature to change it. Key and Time above the score set it for all staves.`,
            `${click} a staff's number to ${s.stavesFixed ? "hide it" : "move, hide or remove it"}. ${s.coarse ? "" : "Drag over the numbers to select several. "}`,
            `${s.coarse ? "Tap" : "Drag over the staves, or click,"} between the names and the clefs to join staves with a brace or bracket.`,
          ]),
        ]
      : []),
    group("On the pages", [
      s.canEdit
        ? `${click} a measure where the key or time signature changes. It stands in the score then, where its key and time signature are set.`
        : `${click} a measure to see its key and time signature in the score.`,
      "A measure where the key or time signature changes has a line at its start and the new values above it.",
    ]),
    s.coarse
      ? group("Touch", ["Drag: scroll · pinch: zoom"])
      : group("Keys", [
          "In the score: arrow keys go from sign to sign, Enter opens it, Esc closes it.",
          ...(s.canEdit
            ? [
                `G: join staves${s.stavesFixed ? "" : ` · ${ALT}↑ ${ALT}↓: move the staff · Delete: remove it`}`,
              ]
            : []),
          "On the pages: A D: the previous and next measure · ← →: change pages · Esc: deselect",
          `${MOD}scroll or a pinch: zoom${s.canEdit ? ` · ${MOD}Z: undo · ${MOD}${SHIFT}Z: redo` : ""}`,
        ]),
  ];
}
