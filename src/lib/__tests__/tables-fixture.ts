// The tracking tables as the tests write them: a table is given as its rows,
// one string each. Empty cells at the end of a row can be left out, as reading
// a table fills them in.

import {
  parseCommentCsv,
  parseHistoryCsv,
  parseLockCsv,
  parseStateCsv,
  parseTaskCsv,
} from "../campaign-tables.ts";

const table =
  (header: string) =>
  (...rows: string[]): string =>
    [header, ...rows].map((line) => `${line}\n`).join("");

const STATE = "task_id,subtask_id,status,encoder,encoded_at,validate_status_1";

export const taskCsv = table(
  "task_id,subtask_id,fragment,locator,allowlist,blocklist,depends_on",
);
export const stateCsv = table(STATE);
/** state.csv with two review columns. */
export const stateCsv2 = table(`${STATE},validate_status_2`);
export const lockCsv = table(
  "task_id,subtask_id,user_id,timestamp,kind,expires",
);
export const historyCsv = table(
  "timestamp,task_id,subtask_id,user_id,action,outcome,detail,command,version,input,pr",
);
export const commentCsv = table(
  "comment_id,task_id,subtask_id,kind,page,measure_start,measure_end,author_id,timestamp,resolved,parent_id,body,fragment",
);

export const taskTable = (...rows: string[]) => parseTaskCsv(taskCsv(...rows));
export const stateTable = (...rows: string[]) =>
  parseStateCsv(stateCsv(...rows));
export const stateTable2 = (...rows: string[]) =>
  parseStateCsv(stateCsv2(...rows));
export const lockTable = (...rows: string[]) => parseLockCsv(lockCsv(...rows));
export const historyTable = (...rows: string[]) =>
  parseHistoryCsv(historyCsv(...rows));
export const commentTable = (...rows: string[]) =>
  parseCommentCsv(commentCsv(...rows));
