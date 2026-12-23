// A campaign walked from its first task to its last with the coordinator's
// decisions, for each number of reviews the wizard offers: the tables as the
// app writes them, a claim, the submission and the reviews of every task.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildCampaignConfig,
  buildStateCsv,
  buildTaskCsv,
  configToYaml,
  piecePath,
  uploadPath,
  type ConfigPiece,
} from "../campaign-init.ts";
import { buildBoard, cardPill } from "../campaign-board.ts";
import { claimRefusal } from "../campaign-claim.ts";
import {
  configFlag,
  parseStateCsv,
  parseTaskCsv,
  passThresholdOf,
  serializeStateCsv,
  serializeTaskCsv,
  STATE_PATH,
  TASK_PATH,
  type LockRow,
} from "../campaign-tables.ts";
import { reachedReviews } from "../coordinator-maintenance.ts";
import {
  acceptedEncoding,
  decideValidation,
  encodingPrecheck,
  encodingVerdict,
  type SubmitDecision,
} from "../coordinator-submission.ts";
import { buildFacsimileMei, initialFacsimileModel } from "../mei-facsimile.ts";
import { buildPieceHead, emptySourceMetadata } from "../source-metadata.ts";
import { tidyMei } from "../mei-format.ts";

const NOW = "2026-12-23T12:00:00Z";
const ENCODER = "42";
const FRAGMENT = piecePath("piece-01");

const SCORE = tidyMei(
  buildFacsimileMei(
    {
      ...initialFacsimileModel([
        {
          image: "img/01.jpg",
          width: 400,
          height: 200,
          measures: [{ ulx: 10, uly: 10, lrx: 100, lry: 90 }],
        },
      ]),
      headXml: buildPieceHead(
        { title: "Piece", composer: "" },
        emptySourceMetadata(),
      ),
    },
    { withBreaks: true },
  ),
);

const PIECES: Record<string, Partial<ConfigPiece>> = {
  "measure detection": { preparation: "measure-detection" },
  "an uploaded encoding": { encoding: uploadPath("piece-01") },
  OMR: { preparation: "omr-instruments" },
};

const lock = (
  task_id: string,
  subtask_id: string,
  user_id: string,
): LockRow => ({
  task_id,
  subtask_id,
  user_id,
  timestamp: NOW,
  kind: subtask_id ? "validation" : "encoding",
  expires: "2026-12-24T12:00:00Z",
});

/** The tables of a new campaign, and what the coordinator does to them. */
function campaign(piece: Partial<ConfigPiece>, reviews: number, self: boolean) {
  const config = buildCampaignConfig(
    {
      name: "test",
      title: "Test",
      description: "",
      license: "CC-BY-4.0",
      sourceHeader: { title: "", composer: "", publisher: "", date: "" },
      images: ["img/01.jpg"],
      rightsAcknowledged: "",
      pieces: [
        {
          id: "piece-01",
          kind: "facsimile",
          path: FRAGMENT,
          zones: [],
          header: { title: "", composer: "" },
          ...piece,
        },
      ],
      required_validations: reviews,
      pass_threshold: reviews,
      allow_self_validation: self,
    },
    ENCODER,
    { central_repository: "o/r", ref: "main", path: "scripts/coordinator.ts" },
    1,
  );
  const yaml = configToYaml(config);
  let taskCsv = buildTaskCsv(config);
  let stateCsv = buildStateCsv(config);
  const tables = () => ({
    tasks: parseTaskCsv(taskCsv),
    state: parseStateCsv(stateCsv),
  });
  const commit = (decision: SubmitDecision) => {
    assert.ok(decision.ok, decision.reason);
    for (const { path, content } of decision.files!) {
      if (path === TASK_PATH) taskCsv = content;
      if (path === STATE_PATH) stateCsv = content;
    }
  };
  const refusal = (task_id: string, subtask_id: string, author: string) => {
    const { tasks, state } = tables();
    return claimRefusal({
      tasks,
      state,
      locks: [],
      intent: {
        task_id,
        subtask_id,
        kind: subtask_id ? "validation" : "encoding",
      },
      author,
      allowSelfValidation: configFlag(yaml, "allow_self_validation"),
      passThreshold: passThresholdOf(yaml, state.validationColumns.length),
    });
  };
  const pr = (author: string) => ({
    number: 7,
    author,
    authorLogin: `u${author}`,
  });
  return {
    tables,
    yaml,
    csv: () => ({ taskCsv, stateCsv }),
    /** The tasks open to claim, in table order. */
    open: () =>
      tables()
        .tasks.filter((t) => t.subtask_id === "")
        .map((t) => t.task_id)
        .filter((t) => refusal(t, "", ENCODER) === null),
    status: (task: string) =>
      tables().state.rows.find((r) => r.task_id === task)!.status,
    submit(task_id: string) {
      const { tasks, state } = tables();
      const common = {
        tasks,
        state,
        locks: [lock(task_id, "", ENCODER)],
        author: ENCODER,
        changedPaths: [FRAGMENT],
        now: NOW,
        expired: [],
      };
      const precheck = encodingPrecheck({
        ...common,
        envelope: null,
        headRef: `encode-${task_id}`,
      });
      assert.ok("task" in precheck);
      const accepted = encodingVerdict({
        ...common,
        task: precheck.task,
        meiValid: true,
        joinFailed: false,
        detail: "",
      });
      assert.ok("state" in accepted);
      commit(
        acceptedEncoding({
          pr: pr(ENCODER),
          task: precheck.task,
          tasks,
          mei: SCORE,
          sideFiles: [],
          accepted,
          held: [],
          pastHistory: [],
        }),
      );
    },
    approve(task_id: string, author: string) {
      assert.equal(refusal(task_id, "S0001", author), null);
      const { state } = tables();
      commit(
        decideValidation({
          pr: pr(author),
          intent: {
            task_id,
            subtask_id: "S0001",
            status: "pass",
            failComments: [],
            wantsComments: true,
          },
          state,
          locks: [lock(task_id, "S0001", author)],
          configText: yaml,
          baseCommentCsv: null,
          changedPaths: [STATE_PATH],
          now: NOW,
          expired: [],
          held: [],
          newId: () => "c1",
        }),
      );
    },
  };
}

for (const [kind, piece] of Object.entries(PIECES))
  for (const [reviews, self] of [
    [0, false],
    [0, true],
    [1, false],
    [1, true],
    [2, false],
    [3, false],
    [3, true],
  ] as const)
    test(`${reviews} reviews${self ? ", self-review" : ""}, a piece from ${kind}: every task opens and ends`, () => {
      const c = campaign(piece, reviews, self);
      const locators: string[] = [];
      for (let task = c.open()[0]; task; task = c.open()[0]) {
        const locator = c
          .tables()
          .tasks.find((t) => t.task_id === task)!.locator;
        locators.push(locator);
        const known = c.tables().tasks.length;
        c.submit(task);
        // An accepted segmentation adds the tasks of the segments at once.
        assert.equal(
          c.tables().tasks.length > known,
          locator === "segmentation",
        );
        for (let n = 0; n < reviews; n++) {
          assert.equal(c.status(task), "validation_required");
          c.approve(task, self ? ENCODER : String(n + 1));
        }
        assert.equal(c.status(task), "completed");
      }
      assert.deepEqual(locators, [
        "measure-zones",
        ...(kind === "an uploaded encoding" ? ["encoding-align"] : []),
        "segmentation",
        ...(kind === "OMR" ? ["staff-layout", "staff-naming"] : []),
        "repeats",
        "scoredef",
        "segment-mdiv-1",
      ]);

      const { tasks, state } = c.tables();
      const { taskCsv, stateCsv } = c.csv();
      assert.ok(state.rows.every((r) => r.status === "completed"));
      assert.equal(state.validationColumns.length, reviews);
      // One review row per task, none without reviews.
      for (const rows of [tasks, state.rows])
        assert.equal(
          rows.filter((r) => r.subtask_id !== "").length,
          reviews ? locators.length : 0,
        );
      assert.equal(serializeTaskCsv(tasks), taskCsv);
      assert.equal(serializeStateCsv(state), stateCsv);
      assert.equal(reachedReviews(stateCsv, c.yaml, []), null);

      const { columns, done } = buildBoard(
        {
          taskDefs: tasks,
          rows: state.rows,
          validationColumns: state.validationColumns,
          locks: [],
          passThreshold: passThresholdOf(c.yaml, reviews),
        },
        [],
        [],
      );
      assert.equal(done, locators.length);
      const card = columns.flatMap((column) => column.cards)[0];
      assert.equal(card.threshold, reviews);
      assert.equal(
        cardPill(card, ENCODER),
        reviews
          ? `done · ${reviews} of ${reviews} review${reviews === 1 ? "" : "s"}`
          : "done",
      );
    });
