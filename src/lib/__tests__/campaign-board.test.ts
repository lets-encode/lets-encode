import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildBoard,
  cardAction,
  cardPill,
  cardSummary,
  cardTitle,
  doneLabel,
  timeAgo,
  buildThreads,
  expiresIn,
  reviewWaitLabel,
} from "../campaign-board.ts";
import {
  parseCommentCsv,
  parseHistoryCsv,
  parseLockCsv,
  parseStateCsv,
  parseTaskCsv,
} from "../campaign-tables.ts";
import { taskName, taskScope } from "../campaign-graph.ts";

const COMMENT_HEADER =
  "comment_id,task_id,subtask_id,kind,page,measure_start,measure_end,author_id,timestamp,resolved,parent_id,body\n";

test("cardTitle is the task's name, then its piece: config name, else piece directory, else basename", () => {
  const names = { "sources/piece-1/score.mei": "Sonata in C" };
  assert.equal(
    cardTitle("sources/piece-1/score.mei", "segment-mdiv-3", names),
    "Encode · Movement 3 · Sonata in C",
  );
  assert.equal(
    cardTitle("sources/piece-1/score.mei", "scoredef", names),
    "Score definition · Sonata in C",
  );
  assert.equal(
    cardTitle("sources/piece-1/score.mei", "segment-mdiv-2", names),
    "Encode · Movement 2 · Sonata in C",
  );
  // Unnamed pieces fall back to the path's piece directory, the wizard's
  // numbered folders as "Piece N"…
  assert.equal(
    cardTitle("sources/piece-2/score.mei", "segmentation", names),
    "Segmentation · Piece 2",
  );
  assert.equal(
    cardTitle("sources/piece-01/score.mei", "scoredef", {}),
    "Score definition · Piece 1",
  );
  assert.equal(
    cardTitle("sources/sonata/score.mei", "segmentation", {}),
    "Segmentation · sonata",
  );
  // …and paths outside the sources/<piece>/score.mei layout to the basename.
  assert.equal(
    cardTitle("sources/score.mei", "segmentation", names),
    "Segmentation · score",
  );
  assert.equal(
    cardTitle("sources/anthem.mei", "segment-mdiv-1", {}),
    "Encode · Movement 1 · anthem",
  );
});

test("taskName and taskScope: the segment is the scope; pre-tasks cover the whole piece", () => {
  assert.equal(taskScope("segment-mdiv-12"), "Movement 12");
  assert.equal(taskScope("measure-zones"), "");
  assert.equal(taskName("measure-zones"), "Measure correction");
  assert.equal(taskName("scoredef"), "Score definition");
  assert.equal(taskName("segment-mdiv-4"), "Encode · Movement 4");
});

test("buildThreads lists a task's comments and fail comments in log order, with replies", () => {
  const comments = parseCommentCsv(
    COMMENT_HEADER +
      "c1,T0002,S0001,fail,1,1,2,111,2026-08-12T10:21:03.348Z,,,Not the correct notes\n" +
      "c2,T0002,S0001,fail,3,,,222,2026-08-12T10:37:24.390Z,true,,resolved earlier\n" +
      "c3,T0002,,comment,,,,333,2026-08-12T10:40:00.000Z,,,a comment\n" +
      "c4,T0001,S0001,fail,1,1,1,111,2026-08-12T09:00:00.000Z,,,other task\n" +
      "c5,T0002,S0001,fail,2,,,111,2026-08-12T11:00:00.000Z,,,later request\n" +
      "c6,T0002,,reply,,,,111,2026-08-12T11:05:00.000Z,,c3,a reply\n",
  );
  assert.deepEqual(
    buildThreads(comments, "T0002").map((t) => [
      t.root.comment_id,
      t.replies.map((r) => r.comment_id),
    ]),
    [
      ["c1", []],
      ["c2", []],
      ["c3", ["c6"]],
      ["c5", []],
    ],
  );
});

test("the done column lists the tasks finished last first", () => {
  const d = {
    taskDefs: parseTaskCsv(
      "task_id,subtask_id,fragment,locator,allowlist,blocklist,depends_on\n" +
        "T0001,,sources/a.mei,,,,\n" +
        "T0001,S0001,sources/a.mei,,,,\n" +
        "T0002,,sources/a.mei,,,,\n" +
        "T0002,S0001,sources/a.mei,,,,\n",
    ),
    rows: parseStateCsv(
      "task_id,subtask_id,status,encoder,encoded_at,validate_status_1\n" +
        "T0001,,completed,7,2026-08-01T00:00:00Z,\n" +
        "T0001,S0001,completed,,,pass|9|2026-08-10T00:00:00Z\n" +
        "T0002,,completed,7,2026-08-02T00:00:00Z,\n" +
        "T0002,S0001,completed,,,pass|9|2026-08-12T00:00:00Z\n",
    ).rows,
    validationColumns: ["validate_status_1"],
    locks: [],
    passThreshold: 1,
  };
  const board = buildBoard(d, [], []);
  const done = board.columns.find((c) => c.key === "done")!;
  assert.deepEqual(
    done.cards.map((c) => c.task),
    ["T0002", "T0001"],
  );
  assert.equal(done.cards[0].finishedAt, "2026-08-12T00:00:00Z");
});

test("attention counts skip replies once their root comment is resolved", () => {
  const d = {
    taskDefs: parseTaskCsv(
      "task_id,subtask_id,fragment,locator,allowlist,blocklist,depends_on\n" +
        "T0001,,sources/a.mei,,,,\n" +
        "T0001,S0001,sources/a.mei,,,,\n",
    ),
    rows: parseStateCsv(
      "task_id,subtask_id,status,encoder,encoded_at,validate_status_1\n" +
        "T0001,,validation_required,7,t,\n" +
        "T0001,S0001,validation_required,,,\n",
    ).rows,
    validationColumns: ["validate_status_1"],
    locks: [],
    passThreshold: 1,
  };
  // c1 answered and resolved: its reply c2 stays unresolved (replies have no
  // resolve control) but needs no attention. c3 is a live comment with a
  // reply c4 — both still count.
  const comments = parseCommentCsv(
    COMMENT_HEADER +
      "c1,T0001,,comment,,,,9,t1,true,,Answered?\n" +
      "c2,T0001,,reply,,,,7,t2,,c1,Yes\n" +
      "c3,T0001,,comment,,,,9,t3,,,Still open?\n" +
      "c4,T0001,,reply,,,,7,t4,,c3,Looking into it\n",
  );
  const board = buildBoard(d, comments, []);
  const card = board.columns.find((c) => c.key === "validation")!.cards[0];
  assert.deepEqual(card.counts, { fails: 0, comments: 2 });
  assert.equal(board.attention, 1);
});

test("the attention count counts tasks, not their comments and change requests", () => {
  const d = {
    taskDefs: parseTaskCsv(
      "task_id,subtask_id,fragment,locator,allowlist,blocklist,depends_on\n" +
        "T0001,,sources/a.mei,,,,\n" +
        "T0001,S0001,sources/a.mei,,,,\n" +
        "T0002,,sources/a.mei,,,,\n" +
        "T0002,S0001,sources/a.mei,,,,\n" +
        "T0003,,sources/a.mei,,,,\n" +
        "T0003,S0001,sources/a.mei,,,,\n",
    ),
    rows: parseStateCsv(
      "task_id,subtask_id,status,encoder,encoded_at,validate_status_1\n" +
        "T0001,,validation_required,7,t,\n" +
        "T0001,S0001,validation_required,,,\n" +
        "T0002,,validation_required,7,t,\n" +
        "T0002,S0001,validation_required,,,\n" +
        "T0003,,completed,7,t,\n" +
        "T0003,S0001,completed,,,pass|9|t\n",
    ).rows,
    validationColumns: ["validate_status_1"],
    locks: [],
    passThreshold: 1,
  };
  // Three open comments on T0001, one on T0002, and one on the done T0003.
  const comments = parseCommentCsv(
    COMMENT_HEADER +
      "c1,T0001,,comment,,,,9,t1,,,One\n" +
      "c2,T0001,,comment,,,,9,t2,,,Two\n" +
      "c3,T0001,,comment,,,,9,t3,,,Three\n" +
      "c4,T0002,,comment,,,,9,t4,,,Four\n" +
      "c5,T0003,,comment,,,,9,t5,,,Five\n",
  );
  assert.equal(buildBoard(d, comments, []).attention, 2);
});

test("a card in review knows whether the viewer submitted it", () => {
  const d = {
    taskDefs: parseTaskCsv(
      "task_id,subtask_id,fragment,locator,allowlist,blocklist,depends_on\n" +
        "T0001,,sources/a.mei,,,,\n" +
        "T0001,S0001,sources/a.mei,,,,\n",
    ),
    rows: parseStateCsv(
      "task_id,subtask_id,status,encoder,encoded_at,validate_status_1\n" +
        "T0001,,validation_required,7,2026-08-01T00:00:00Z,\n" +
        "T0001,S0001,validation_required,,,\n",
    ).rows,
    validationColumns: ["validate_status_1"],
    locks: [],
    passThreshold: 1,
  };
  const card = (viewer: string) =>
    buildBoard(d, [], [], viewer)
      .columns.flatMap((c) => c.cards)
      .find((c) => c.task === "T0001")!;
  assert.equal(card("7").column, "validation");
  assert.equal(card("7").submittedByViewer, true);
  assert.equal(
    card("7").slots.some((s) => s.claimable),
    false,
  );
  assert.equal(card("9").submittedByViewer, false);
  assert.equal(
    card("9").slots.some((s) => s.claimable),
    true,
  );
});

test("a task in review is titled as its review, with the action the viewer has", () => {
  const board = (status: string, locks = "") =>
    buildBoard(
      {
        taskDefs: parseTaskCsv(
          "task_id,subtask_id,fragment,locator,allowlist,blocklist,depends_on\n" +
            "P0001,,sources/a.mei,measure-zones,,,\n" +
            "P0001,S0001,sources/a.mei,measure-zones,,,\n" +
            "P0002,,sources/a.mei,segmentation,,,P0001\n",
        ),
        rows: parseStateCsv(
          "task_id,subtask_id,status,encoder,encoded_at,validate_status_1\n" +
            `P0001,,${status},7,2026-08-01T00:00:00Z,\n` +
            "P0001,S0001,validation_required,,,\n" +
            "P0002,,encoding_required,,,\n",
        ).rows,
        validationColumns: ["validate_status_1"],
        locks: parseLockCsv(
          `task_id,subtask_id,user_id,timestamp,kind,expires\n${locks}`,
        ),
        passThreshold: 1,
      },
      [],
      [],
      "9",
    );
  const card = (b: ReturnType<typeof board>) =>
    b.columns.flatMap((c) => c.cards).find((c) => c.task === "P0001")!;

  const open = card(board("encoding_required"));
  assert.equal(open.title, "Measure correction · a");
  assert.equal(cardAction(open, "9"), "claim");
  const held = card(
    board(
      "encoding_required",
      "P0001,,9,2026-08-01T00:00:00Z,encoding,2126-08-02T00:00:00Z\n",
    ),
  );
  assert.match(cardPill(held, "9"), /^in progress · you · expires in/);
  assert.equal(cardAction(held, "9"), "continue");
  assert.equal(cardAction({ ...held, worker: null }, "9"), null);

  const review = card(board("validation_required"));
  assert.equal(review.title, "Review · Measure correction · a");
  assert.equal(cardAction(review, "9"), "claim-review");
  assert.equal(
    cardAction(
      card(
        board(
          "validation_required",
          "P0001,S0001,9,2026-08-01T00:00:00Z,validation,2126-08-02T00:00:00Z\n",
        ),
      ),
      "9",
    ),
    "continue-review",
  );
  // No task of a segment yet: the segmentation will add them.
  assert.equal(board("encoding_required").growing, true);
});

test("a card carries the viewer's rejected submission under the claim they hold", () => {
  const d = {
    taskDefs: parseTaskCsv(
      "task_id,subtask_id,fragment,locator,allowlist,blocklist,depends_on\n" +
        "T0002,,sources/a.mei,segment-mdiv-2,,,\n" +
        "T0002,S0001,sources/a.mei,segment-mdiv-2,,,\n",
    ),
    rows: parseStateCsv(
      "task_id,subtask_id,status,encoder,encoded_at,validate_status_1\n" +
        "T0002,,encoding_required,,,\n" +
        "T0002,S0001,pending,,,\n",
    ).rows,
    validationColumns: ["validate_status_1"],
    locks: [
      {
        task_id: "T0002",
        subtask_id: "",
        user_id: "7",
        timestamp: "2026-10-28T13:26:05Z",
        kind: "encoding",
        expires: "2099-01-01T00:00:00Z",
      },
    ],
    passThreshold: 1,
  };
  const history = parseHistoryCsv(
    "timestamp,task_id,subtask_id,user_id,action,outcome,detail,command,version,input,pr\n" +
      "2026-10-28T13:26:05Z,T0002,,7,claim_encoding,accepted,,,,,10\n" +
      "2026-10-28T13:27:24Z,T0002,,7,submit_encoding,rejected,mei_invalid,,,,12\n",
  );
  const card = (viewer: string) =>
    buildBoard(d, [], history, viewer)
      .columns.flatMap((c) => c.cards)
      .find((c) => c.task === "T0002")!;
  assert.deepEqual(card("7").rejected, {
    pr: "12",
    at: "2026-10-28T13:27:24Z",
    reason: "mei_invalid",
  });
  assert.equal(card("9").rejected, null);
  assert.equal(card("").rejected, null);
});

test("cardSummary describes the task by kind and stage", () => {
  const card = {
    column: "ready" as const,
    locator: "segment-mdiv-2",
    pre: false,
    omr: false,
    hasNotes: false,
  };
  assert.equal(cardSummary(card), "Encode the music of this segment.");
  assert.equal(
    cardSummary({ ...card, omr: true, hasNotes: true }),
    "Check the notes of this segment against the pages; correct and complete them.",
  );
  assert.equal(
    cardSummary({ ...card, omr: true }),
    "Correct the notes read automatically from this segment.",
  );
  assert.equal(
    cardSummary({ ...card, locator: "measure-zones", pre: true }),
    "Check the measure boxes on each page and correct the wrong ones.",
  );
  assert.equal(
    cardSummary({
      ...card,
      column: "validation",
      locator: "scoredef",
      pre: true,
    }),
    "Check that the staves, clefs, key signatures and time signatures are those of the pages.",
  );
  assert.equal(
    cardSummary({ ...card, column: "validation" }),
    "Compare the encoding with the facsimile and approve it or request changes.",
  );
  assert.equal(cardSummary({ ...card, column: "done" }), "");
});

test("a segment has notes before the work with an uploaded encoding or an earlier submission", () => {
  const board = (setup: string, history: string) =>
    buildBoard(
      {
        taskDefs: parseTaskCsv(
          "task_id,subtask_id,fragment,locator,allowlist,blocklist,depends_on\n" +
            `P0001,,sources/a.mei,${setup},,,\n` +
            "T0001,,sources/a.mei,segment-mdiv-1,,,\n",
        ),
        rows: parseStateCsv(
          "task_id,subtask_id,status,encoder,encoded_at,validate_status_1\n" +
            "P0001,,completed,,,\nT0001,,encoding_required,,,\n",
        ).rows,
        validationColumns: ["validate_status_1"],
        locks: [],
        passThreshold: 1,
        allowSelfValidation: false,
      },
      [],
      parseHistoryCsv(
        "timestamp,task_id,subtask_id,user_id,action,outcome,detail,pr\n" +
          history,
      ),
    )
      .columns.flatMap((c) => c.cards)
      .map((c) => [c.task, c.hasNotes]);
  const submitted = (outcome: string) =>
    `2026-12-01T00:00:00Z,T0001,,1,submit_encoding,${outcome},,7\n`;
  const of = (task: string, setup: string, history = "") =>
    board(setup, history).find(([id]) => id === task)?.[1];
  assert.equal(of("T0001", "measure-zones"), false);
  assert.equal(of("T0001", "measure-zones", submitted("rejected")), false);
  assert.equal(of("T0001", "measure-zones", submitted("accepted")), true);
  assert.equal(of("T0001", "encoding-align"), true);
  assert.equal(of("P0001", "encoding-align"), false);
});

test("doneLabel gives the review count, or done, and when the task finished", () => {
  const now = Date.parse("2026-10-06T12:00:00Z");
  const at = "2026-09-29T12:00:00Z";
  assert.equal(
    doneLabel({ doneLine: "1 of 1 review", finishedAt: at }, now),
    "1 of 1 review · 7 d ago",
  );
  assert.equal(
    doneLabel({ doneLine: "", finishedAt: at }, now),
    "done · 7 d ago",
  );
  assert.equal(
    doneLabel({ doneLine: "", finishedAt: "2026-10-06T12:00:00Z" }, now),
    "done · just now",
  );
  assert.equal(
    doneLabel({ doneLine: "2 of 2 reviews", finishedAt: "" }, now),
    "2 of 2 reviews",
  );
});

test("reviewWaitLabel names the viewer's reviews, other people's and the unclaimed ones", () => {
  assert.equal(reviewWaitLabel(0, 1, 0, 0), "waits for 1 more review");
  assert.equal(reviewWaitLabel(0, 1, 1, 0), "your review in progress");
  assert.equal(
    reviewWaitLabel(0, 1, 0, 1),
    "1 review in progress by someone else",
  );
  assert.equal(
    reviewWaitLabel(0, 4, 1, 2),
    "your review in progress · 2 reviews in progress by others · waits for 1 more review",
  );
  assert.equal(reviewWaitLabel(1, 3, 0, 2), "2 reviews in progress by others");
  assert.equal(
    reviewWaitLabel(0, 1, 0, 0, true),
    "waits for 1 more review from someone else",
  );
});

test("expiresIn names the time left on a claim, or that it has run out", () => {
  const now = Date.parse("2026-10-06T12:00:00Z");
  assert.equal(expiresIn("2026-10-08T13:00:00Z", now), "expires in 2 d");
  assert.equal(expiresIn("2026-10-06T17:30:00Z", now), "expires in 5 h");
  assert.equal(expiresIn("2026-10-06T12:20:00Z", now), "expires in 20 min");
  assert.equal(expiresIn("2026-10-06T11:00:00Z", now), "expired");
  assert.equal(expiresIn("not a date", now), "");
});

test("timeAgo says how long ago, and nothing for an unreadable time", () => {
  const now = Date.parse("2026-10-06T12:00:00Z");
  assert.equal(timeAgo("2026-10-06T11:59:40Z", now), "just now");
  assert.equal(timeAgo("2026-10-06T11:55:00Z", now), "5 min ago");
  assert.equal(timeAgo("2026-10-04T12:00:00Z", now), "2 d ago");
  assert.equal(timeAgo("", now), "");
});

test("blocked card waitsFor lists all unmet dependencies and drops completed ones", () => {
  const taskDefs = parseTaskCsv(
    "task_id,subtask_id,fragment,locator,allowlist,blocklist,depends_on\n" +
      "P0003,,sources/a.mei,repeats,,,\n" +
      "P0003,S0001,sources/a.mei,repeats,,,\n" +
      "P0006,,sources/a.mei,scoredef,,,\n" +
      "P0006,S0001,sources/a.mei,scoredef,,,\n" +
      "T0002,,sources/a.mei,segment-section-1-2,,,P0003 P0006\n" +
      "T0002,S0001,sources/a.mei,segment-section-1-2,,,\n",
  );
  const boardWith = (p3: string, p6: string) =>
    buildBoard(
      {
        taskDefs,
        rows: parseStateCsv(
          "task_id,subtask_id,status,encoder,encoded_at,validate_status_1\n" +
            `P0003,,${p3},,,\n` +
            "P0003,S0001,pending,,,\n" +
            `P0006,,${p6},,,\n` +
            "P0006,S0001,pending,,,\n" +
            "T0002,,encoding_required,,,\n" +
            "T0002,S0001,pending,,,\n",
        ).rows,
        validationColumns: ["validate_status_1"],
        locks: [],
        passThreshold: 1,
      },
      [],
      [],
      "7",
    );
  const both = boardWith("encoding_required", "validation_required")
    .columns.flatMap((c) => c.cards)
    .find((c) => c.task === "T0002")!;
  assert.equal(
    both.waitsFor,
    `${taskName("repeats")}, ${taskName("scoredef")}`,
  );
  const one = boardWith("completed", "validation_required")
    .columns.flatMap((c) => c.cards)
    .find((c) => c.task === "T0002")!;
  assert.equal(one.waitsFor, taskName("scoredef"));
});
