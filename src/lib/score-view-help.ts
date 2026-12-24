// The help of the score viewer in the review of an encoding and in the score
// view, shown by the toolbar's ? button.

import type { HelpGroup } from "./zones/editor-help.ts";
import { MOD } from "./zones/editor-help.ts";

/** `reviewing`: the viewer reviews an encoding; `segment`: only the measures
    of the task's segment can be selected. */
export const scoreViewHelp = ({
  reviewing,
  segment,
  coarse,
}: {
  reviewing: boolean;
  segment: boolean;
  /** A touch screen. */
  coarse: boolean;
}): HelpGroup[] => [
  {
    title: "Compare",
    lines: [
      [
        "The pages and the encoding show the same measures. A selected measure is marked in both.",
      ],
      ...(segment
        ? [["Pale measures belong to other tasks and cannot be selected."]]
        : []),
      [
        "The measures of a comment or change request have a red box, the selected measure a blue one.",
      ],
      ["“Empty staves” shows or hides the staves without notes in a system."],
    ],
  },
  ...(reviewing
    ? [
        {
          title: "Review",
          lines: [
            ["“Approve”: the encoding agrees with the pages."],
            [
              "“Request changes”: say what to change. The page and the measure are those of the selected measure.",
            ],
          ],
        },
      ]
    : []),
  coarse
    ? {
        title: "Touch",
        lines: [
          ["Tap a measure: select it"],
          ["Drag: scroll the pages · pinch: zoom"],
        ],
      }
    : {
        title: "Mouse and keys",
        lines: [
          ["Click a measure: select it"],
          ["A, D: previous, next measure"],
          ["Esc: deselect"],
          [`${MOD}scroll or a pinch: zoom`],
        ],
      },
];
