// What the viewer does on a task's own page: edits the task, reviews it or
// only reads it. The page's side panel states it on its first line
// (WorkModeBand.svelte) and the page takes the colour of its stage. No
// Svelte, no GitHub.

import { buildRecord, stageOf, type BoardCard } from "./campaign-board.ts";
import { handle, type Logins } from "./campaign-graph.ts";

export interface WorkMode {
  kind: "edit" | "review" | "read";
  /** The stage whose colour the page takes (data-stage, ui.css). */
  stage: ReturnType<typeof stageOf>;
  heading: string;
  /** Read-only: the reason, or how to change it; '' where there is none to
      give. */
  detail: string;
  /** The viewer lost the task: the detail reads as a warning. */
  lost: boolean;
}

/** Where the review of a submitted task stands, for a viewer who cannot
    review it now. */
export const reviewWait = (card: Pick<BoardCard, "slots">): string =>
  card.slots.some((s) => s.key === "review")
    ? "Another volunteer is reviewing it"
    : "Waits for a review by another volunteer";

/** Why the page of `card` is read-only for the viewer. */
function readOnlyDetail(card: BoardCard, viewer: string): string {
  if (!viewer) return "";
  switch (card.column) {
    case "blocked":
      return `Waits for ${card.waitsFor}`;
    case "ready":
      return card.pre ? "Claim the task to edit it" : "Not claimed";
    case "encoding":
      if (!card.worker) return "";
      if (!card.worker.mine) return `${card.worker.login} is editing`;
      return card.pre ? "" : "You edit this task in mei-friend";
    case "validation":
      if (card.slots.some((s) => s.claimable))
        return "Claim the task to review it";
      return reviewWait(card);
    case "done":
      return "The task is done";
  }
}

export function workMode(
  card: BoardCard,
  {
    viewer,
    logins = {},
    encoder = "",
    editing = false,
    submitting = false,
    claimRanOut = false,
  }: {
    /** The viewer's user id; '' while logged out. */
    viewer: string;
    logins?: Logins;
    /** The user id of who submitted the work; '' for none. */
    encoder?: string;
    /** The page's editing controls are enabled. */
    editing?: boolean;
    /** The viewer's submission of the task is still being processed. */
    submitting?: boolean;
    /** The viewer's claim ended while the page was open. */
    claimRanOut?: boolean;
  },
): WorkMode {
  if (editing)
    return {
      kind: "edit",
      stage: card.pre ? "pre" : "encode",
      heading: "You are editing",
      detail: "",
      lost: false,
    };
  if (buildRecord(card, viewer).some((r) => r.mine))
    return {
      kind: "review",
      stage: "review",
      heading: !encoder
        ? "Reviewing"
        : encoder === viewer
          ? "Reviewing your own work"
          : `Reviewing the work of ${handle(logins, encoder)}`,
      detail: "",
      lost: false,
    };
  return {
    kind: "read",
    stage: stageOf(card),
    heading: "Read-only",
    detail: claimRanOut
      ? "Your claim has run out"
      : submitting
        ? "Your submission is being processed"
        : readOnlyDetail(card, viewer),
    lost: claimRanOut,
  };
}
