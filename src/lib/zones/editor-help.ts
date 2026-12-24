// The help of the page viewers, shown by their toolbar's ? button: the measure
// correction's, the staff layout's and naming's, the segmentation's, the repeats
// and endings', the changes' and the encoding alignment's, each as groups of
// short lines.

// Shortcut names as the viewer's keyboard labels them.
export const mac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.userAgent);
export const MOD = mac ? "⌘" : "Ctrl+";
export const SHIFT = mac ? "⇧" : "Shift+";
// A help line is text with colour words, each set in the colour it names.
export type HelpPart = string | { text: string; tone: string };
export interface HelpGroup {
  title: string;
  lines: HelpPart[][];
}

/** The title of the button that shows where two boxes overlap. */
export const overlapTitle = (boxName: string): string =>
  boxName === "measure"
    ? "Show or hide the red mark where two boxes share more than half of the smaller one"
    : "Show or hide the yellow mark where two boxes overlap";

/** What the help says depends on. */
export interface HelpState {
  /** The instruments step is in view. */
  readonly step4: boolean;
  readonly canEdit: boolean;
  /** A touch screen. */
  readonly coarse: boolean;
  /** What one box of the active layer is called. */
  readonly boxName: string;
  readonly omr: boolean;
  /** The task is a segmentation. */
  readonly segmentation: boolean;
  /** The task sets the repeats and endings. */
  readonly repeats: boolean;
  /** The task sets the changes of key and time signature. */
  readonly changes?: boolean;
}

const UNDO = `${MOD}Z: undo · ${MOD}${SHIFT}Z: redo`;
const ZOOM = `${MOD}scroll or a pinch: zoom`;

// Where measures are selected and not edited: the keys, or the touches.
const selectingKeys = (
  { canEdit, coarse }: Pick<HelpState, "canEdit" | "coarse">,
  item: string,
  /** The arrow keys change pages. */
  arrows = true,
): HelpGroup =>
  coarse
    ? {
        title: "Touch",
        lines: [
          ["Tap a measure: select it"],
          ["Drag: scroll the pages · pinch: zoom"],
        ],
      }
    : {
        title: "Keys",
        lines: [
          [
            `Tab: into a page's measures · A D: the previous and next ${item} · Esc: deselect`,
          ],
          [arrows ? `← →: change pages · ${ZOOM}` : ZOOM],
          ...(canEdit ? [[UNDO]] : []),
        ],
      };

// The repeats and endings and the changes of key and time signature are set on
// the measures of the open segment.
const measuresHelp = (s: HelpState): HelpGroup[] => [
  {
    title: "On the page",
    lines: [
      ...(s.changes
        ? [
            [
              "A measure where the key or time signature changes has a line at its start and the new values above it.",
            ],
            [
              "The preview shows the key and time signature in force at the selected measure, else at the first measure of the page. If the page prints something else, a change is missing.",
            ],
          ]
        : [
            [
              "Repeat start: in the measure's label. Repeat end, double repeat, double and final barline: in a label at the box's top right.",
            ],
            [
              "Ending: a bracket with its number over its measures. Segno, coda, D.C., D.S., Fine and To Coda: tags at the box's bottom right.",
            ],
          ]),
      ["Measures outside the open segment are dimmed and cannot be selected."],
    ],
  },
  selectingKeys(s, "measure"),
];

const segmentationHelp = (s: HelpState): HelpGroup[] => [
  {
    title: "On the page",
    lines: [
      ["Movement start: a double bar with a filled label."],
      ["Section start: a single bar with a label."],
      [
        "The measures of one segment share a colour, that of its dot in the list.",
      ],
    ],
  },
  selectingKeys(s, "start"),
];

const namingHelp = (s: HelpState): HelpGroup[] => [
  {
    title: "What the names are for",
    lines: [
      [
        "The automatic recognition reads each staff on its own and cannot tell which instrument the staff belongs to. The names put every staff on the right staff of the score and make its list of instruments, with brackets, braces and groups.",
      ],
      [
        `The page button in the toolbar shows the whole pages instead of each system's beginning.${s.canEdit && !s.coarse ? ` ${UNDO}.` : ""}`,
      ],
    ],
  },
  ...(s.canEdit
    ? [
        {
          title: "Names and parts",
          lines: [
            [
              "First system: for every staff the full and short name as printed, and the parts it carries (I, II; 1.2.3 for three players on one staff). The other systems choose from these instruments; New instrument… adds one, marked “new”.",
            ],
            [
              "One instrument on several staves gets one name with different parts: Flöte with the parts I and II, not Flöte I and Flöte II. A staff both play is I.II.",
            ],
            [
              "A grand staff gets a part only where several players have one each (Harfe 1, Harfe 2: Harfe, parts 1 and 2). Groups join instruments printed together, such as the woodwinds.",
            ],
          ],
        },
        {
          title: "Warnings",
          lines: [
            [
              "At a name: no printed name was read for this staff, so it is named by its place in the system. Check it; the button beside it says that it is right.",
            ],
            [
              "“Possibly named twice”: an instrument named like another one or like a part of it, such as Flöte I beside Flöte. “Make it Flöte, part I” joins them on every page.",
            ],
            ["The staves are transcribed meanwhile; Submit waits for it."],
          ],
        },
      ]
    : [
        {
          title: "On the page",
          lines: [
            [
              "Beside every staff stand its instrument and, in grey, its parts. The column beside each system shows the brackets, braces and groups the names make; point at one for its name.",
            ],
          ],
        },
        {
          title: "Warnings",
          lines: [
            [
              "At a name: no printed name was read for this staff, so it was named by its place in the system.",
            ],
            [
              "“Possibly named twice”: an instrument that looks like a part of another one, such as Flöte I beside Flöte. Request changes: it should be Flöte with the part I.",
            ],
          ],
        },
      ]),
];

const COVERS: Record<string, string> = {
  measure:
    "One box per measure: from barline to barline, over all staves of the system.",
  staff:
    "One box per staff: around its lines, over the whole length of the system.",
  "grand staff":
    "One box around the staves one performer plays together, often joined by a brace.",
};

// What a right box covers, and the colours on the page.
const boxesGroup = (s: HelpState): HelpGroup => ({
  title: "Boxes",
  lines: [
    ...(COVERS[s.boxName] ? [[COVERS[s.boxName]]] : []),
    [
      ...(s.omr
        ? [
            { text: "Wine red", tone: "staff" },
            ": staff · ",
            { text: "dark green", tone: "grand" },
            ": grand staff · ",
            { text: "teal", tone: "measure" },
            ": measure",
          ]
        : [
            { text: "Blue bracket", tone: "system" },
            " before the number: the measure starts a system",
          ]),
    ],
    s.boxName === "measure"
      ? [
          { text: "Red", tone: "overlap" },
          ": two boxes share more than half of the smaller one, as two boxes on one measure do",
        ]
      : [{ text: "Yellow", tone: "plain" }, ": two boxes overlap"],
  ],
});

const drawingGroup = (s: HelpState): HelpGroup =>
  s.coarse
    ? {
        title: "Touch",
        lines: [
          [
            `Draw (the box with a finger) on: drag on the page for a new ${s.boxName}; tap a box to select it, then drag it, its edges or its corners.`,
          ],
          [
            "Without dragging: tap a corner of the selected box, then where it should go.",
          ],
          [
            "Draw off: drag to scroll. Tap a box twice to select it and turn Draw on.",
          ],
          [
            "Select several (the squares with a tick): tap boxes to add them or take them out, then drag one to move them all.",
          ],
          ["Pinch: zoom"],
        ],
      }
    : {
        title: "Mouse",
        lines: [
          [
            `Drag on the page: a new ${s.boxName}. Or click one corner, then the opposite one.`,
          ],
          [
            "Drag a box: move it. Drag an edge or a corner: resize it. Or click a corner, then where it should go.",
          ],
          [`${MOD}drag a box: copy it`],
          [
            `${SHIFT}click a box or ${SHIFT}drag on the page: select several, to move, copy or delete them together`,
          ],
        ],
      };

const boxKeys = (s: HelpState): HelpGroup => ({
  title: "Keys",
  lines: s.canEdit
    ? [
        [
          `N: a new box beside the selected one · ${mac ? "⌫" : "Delete"}: delete it`,
        ],
        [`Arrows: move the box, with ${SHIFT.replace("+", "")} 5 times as far`],
        [
          "Tab: into a page's boxes · A D: the previous and next box · Esc: deselect",
        ],
        [`← → without a selected box: change pages · ${ZOOM}`],
        [UNDO],
      ]
    : [
        [
          "Tab: into a page's boxes · A D: the previous and next box · Esc: deselect",
        ],
        [`← →: change pages · ${ZOOM}`],
      ],
});

/** The help for the step in view. */
export const helpGroups = (s: HelpState): HelpGroup[] =>
  s.segmentation
    ? segmentationHelp(s)
    : s.repeats || s.changes
      ? measuresHelp(s)
      : s.step4
        ? namingHelp(s)
        : [
            boxesGroup(s),
            ...(s.canEdit ? [drawingGroup(s)] : []),
            ...(s.coarse ? [] : [boxKeys(s)]),
          ];

/** The encoding alignment's help. */
export const alignHelp = (
  s: Pick<HelpState, "canEdit" | "coarse">,
): HelpGroup[] => [
  {
    title: "Compare",
    lines: [
      [
        "Every measure box on the pages holds a measure of the encoding. A selected measure is marked on the page and in the score: both should be the same music.",
      ],
      [
        "A lock marks an anchored measure: it stays where it is, unless a choice puts it out of order.",
      ],
    ],
  },
  ...(s.canEdit
    ? [
        {
          title: "Correct",
          lines: [
            [
              "Wrong measure: choose another one in the list. The measures around it are placed again to fit, up to the next anchored one.",
            ],
            [
              "“Change the encoding”: where the encoding has a measure too many or too few, or divides one differently.",
            ],
            [
              "“Correct boxes”: where a box is missing or stands on no measure.",
            ],
            [
              "A measure the encoding lacks stays empty: its notes are entered in the encoding task.",
            ],
          ],
        },
      ]
    : []),
  selectingKeys(s, "measure", false),
];
