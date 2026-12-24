// The help of the score definition's parts "Staves" and "Groups", shown by their
// toolbar's ? button. That of the part "Changes" is the pages' (editor-help.ts).

import { MOD, SHIFT, type HelpGroup } from "../zones/editor-help.ts";

/** What the help says depends on. */
export interface SetupHelpState {
  groups: boolean;
  canEdit: boolean;
  /** A touch screen. */
  coarse: boolean;
  /** The piece has an uploaded encoding. */
  encoded: boolean;
  /** The piece's staves come from the staff naming. */
  stavesFixed: boolean;
}

const stavesLines = (s: SetupHelpState): string[] => [
  "One row for each staff of the first system, from top to bottom, with the name as printed. The second staff of a piano or harp has no name.",
  "Key signature and transposition: only where a staff differs from the score. A name with a pitch, like Clarinetto in B, sets the transposition.",
  s.stavesFixed
    ? "The staves come from the staff naming. They cannot be added or removed here."
    : `Enter in the last name adds the next staff. ${s.coarse ? "Drag" : "Drag, or move with the arrow keys,"} the handle under a number to change the order.`,
];
const groupsLines = (s: SetupHelpState): string[] => [
  `${s.coarse ? "Tap" : "Click"} the first and the last staff of a group in the preview, then choose the symbol.`,
  "A brace joins the staves of one instrument, like a piano, or of a pair, like Horn 1 and 2. A bracket joins a section, like the strings.",
  "A group can lie inside one other group, such as the violins inside the strings.",
];

export function setupHelp(s: SetupHelpState): HelpGroup[] {
  const compare = s.groups
    ? "The preview should show the braces, brackets and barlines the page prints before and through the staves. If it prints none, there is nothing to enter."
    : "The preview should show the names, clefs, key and time signature the page prints.";
  const group = (title: string, lines: string[]): HelpGroup => ({
    title,
    lines: lines.map((line) => [line]),
  });
  return [
    group("Page and preview", [
      compare,
      ...(s.encoded && !s.groups
        ? [
            "The music is that of the encoding. Compare the notes of each staff with the page, also at other measures.",
          ]
        : []),
      ...(s.groups ? [] : ["The eye hides a staff in the preview only."]),
    ]),
    ...(s.canEdit
      ? [
          s.groups
            ? group("Groups", groupsLines(s))
            : group("Staves", stavesLines(s)),
        ]
      : []),
    s.coarse
      ? group("Touch", ["Drag: scroll · pinch: zoom"])
      : group("Keys and mouse", [
          ...(s.groups
            ? []
            : [
                `Click a staff in the preview: marks its row${s.canEdit ? " · double click: into the field" : ""}`,
              ]),
          `${MOD}scroll or a pinch: zoom · Esc: deselect`,
          ...(s.canEdit ? [`${MOD}Z: undo · ${MOD}${SHIFT}Z: redo`] : []),
        ]),
  ];
}
