// The commands of the setup tasks' pages (zones, score definition, alignment),
// run through invoke() as those of commands.ts. A registry of their own keeps
// the code that builds and joins scores out of the start of the other pages.

import { claimTask } from "./commands/claim.ts";
import { saveDraft } from "./commands/drafts.ts";
import {
  readFacsimile,
  submitEncodingAlignment,
  submitOmrLayout,
  submitRepeats,
  submitSegmentation,
  submitZones,
} from "./commands/pre-task.ts";
import { submitScoreDefinition } from "./commands/score-definition.ts";

export type { DraftInput } from "./commands/drafts.ts";
export type { FacsimileTaskData } from "./commands/pre-task.ts";

export const setupCommands = {
  readFacsimile,
  claimTask,
  saveDraft,
  submitZones,
  submitOmrLayout,
  submitSegmentation,
  submitRepeats,
  submitScoreDefinition,
  submitEncodingAlignment,
};
