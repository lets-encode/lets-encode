import { test } from "node:test";
import assert from "node:assert/strict";

import {
  clipTitle,
  parseCsv,
  parseTaskCsv,
  parseStateCsv,
  serializeStateCsv,
  parseLockCsv,
  serializeLockCsv,
  parseHistoryCsv,
  appendHistory,
  parseCommentCsv,
  serializeCommentCsv,
  appendComments,
  findRow,
  isPassVerdict,
  configNumber,
  configPieces,
  configPageAddresses,
  configPieceRegions,
  passThresholdOf,
} from "../campaign-tables.ts";
import { buildCampaignConfig, configToYaml } from "../campaign-init.ts";

const STATE =
  "task_id,subtask_id,status,encoder,encoded_at,validate_status_1\n" +
  "T0001,,encoding_required,,,\n" +
  "T0001,S0001,pending,,,\n";

test("parseCsv: quoting, escaped quotes, embedded newlines, trailing and blank lines", () => {
  const cases: [string, string, string[][]][] = [
    ["quoted field with embedded comma", 'a,"b,c",d\n', [["a", "b,c", "d"]]],
    ["escaped quote", 'a,"b""c",d\n', [["a", 'b"c', "d"]]],
    [
      "newline inside a quoted field",
      'a,"line 1\nline 2",d\n',
      [["a", "line 1\nline 2", "d"]],
    ],
    [
      "no trailing empty row after a final newline",
      "x,y\n1,2\n",
      [
        ["x", "y"],
        ["1", "2"],
      ],
    ],
    [
      "blank lines are not records",
      "x,y\n\n1,2\n\n",
      [
        ["x", "y"],
        ["1", "2"],
      ],
    ],
    [
      "a leading UTF-8 byte order mark is not part of the first field",
      "﻿x,y\n1,2\n",
      [
        ["x", "y"],
        ["1", "2"],
      ],
    ],
  ];
  for (const [label, input, expected] of cases) {
    assert.deepEqual(parseCsv(input), expected, label);
  }
});

test("configNumber: reads a positive integer, falling back on 0 or absence", () => {
  assert.equal(
    configNumber(
      "locking:\n  stale_after_minutes: 90\n",
      "stale_after_minutes",
      120,
    ),
    90,
  );
  assert.equal(
    configNumber(
      "locking:\n  stale_after_minutes: 0\n",
      "stale_after_minutes",
      120,
    ),
    120,
  );
  assert.equal(configNumber(null, "stale_after_minutes", 120), 120);
});

test("parseTaskCsv: task and subtask rows become keyed objects", () => {
  const rows = parseTaskCsv(
    "task_id,subtask_id,fragment,locator,allowlist,blocklist,depends_on\n" +
      "T0001,,sources/score.mei,,,,P0002\n" +
      "T0001,S0001,sources/score.mei,m-12,,,\n",
  );
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    task_id: "T0001",
    subtask_id: "",
    fragment: "sources/score.mei",
    locator: "",
    allowlist: "",
    blocklist: "",
    depends_on: "P0002",
  });
  assert.equal(rows[1].subtask_id, "S0001");
  assert.equal(rows[1].locator, "m-12");
});

test("parseStateCsv: exposes validation columns and keyed task/subtask rows", () => {
  const { validationColumns, rows } = parseStateCsv(STATE);
  assert.deepEqual(validationColumns, ["validate_status_1"]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].task_id, "T0001");
  assert.equal(rows[0].subtask_id, "");
  assert.equal(rows[0].status, "encoding_required");
  assert.equal(rows[1].subtask_id, "S0001");
  assert.equal(rows[1].status, "pending");
  assert.equal(rows[1].validate_status_1, "");
});

test("parseStateCsv: multiple validation columns", () => {
  const { validationColumns } = parseStateCsv(
    "task_id,subtask_id,status,encoder,encoded_at,validate_status_1,validate_status_2,validate_status_3\n" +
      "T0001,S0001,completed,,,pass|a|t,pass|b|t,pass|c|t\n",
  );
  assert.deepEqual(validationColumns, [
    "validate_status_1",
    "validate_status_2",
    "validate_status_3",
  ]);
});

test("serializeStateCsv: round-trips with parseStateCsv", () => {
  assert.equal(serializeStateCsv(parseStateCsv(STATE)), STATE);
});

test("lock.csv: a header-only table and an empty row list round-trip", () => {
  const header = "task_id,subtask_id,user_id,timestamp,kind,expires\n";
  assert.deepEqual(parseLockCsv(header), []);
  assert.equal(serializeLockCsv([]), header);
});

test("parseLockCsv: rows become objects", () => {
  const rows = parseLockCsv(
    "task_id,subtask_id,user_id,timestamp,kind,expires\nT0001,,bob,2026-06-25T10:00:00Z,encoding,2026-06-25T12:00:00.000Z\n",
  );
  assert.deepEqual(rows, [
    {
      task_id: "T0001",
      subtask_id: "",
      user_id: "bob",
      timestamp: "2026-06-25T10:00:00Z",
      kind: "encoding",
      expires: "2026-06-25T12:00:00.000Z",
    },
  ]);
});

test("serializeLockCsv: round-trips with parseLockCsv", () => {
  const text =
    "task_id,subtask_id,user_id,timestamp,kind,expires\n" +
    "T0001,,bob,2026-06-25T10:00:00Z,encoding,2026-06-25T12:00:00.000Z\n" +
    "T0001,S0001,carol,2026-06-25T10:05:00Z,validation,2026-06-25T12:05:00.000Z\n";
  assert.equal(serializeLockCsv(parseLockCsv(text)), text);
});

test("appendHistory: appends rows, keeping existing lines verbatim", () => {
  const header =
    "timestamp,task_id,subtask_id,user_id,action,outcome,detail,command,version,input,pr\n";
  const row = {
    timestamp: "t1",
    task_id: "T0001",
    subtask_id: "",
    user_id: "bob",
    action: "claim_encoding",
    outcome: "accepted",
    detail: "",
  };
  const once = appendHistory(header, [row]);
  assert.equal(once, header + "t1,T0001,,bob,claim_encoding,accepted,,,,,\n");
  const twice = appendHistory(once, [
    { ...row, timestamp: "t2", outcome: "rejected", detail: "already_locked" },
  ]);
  assert.equal(
    twice,
    header +
      "t1,T0001,,bob,claim_encoding,accepted,,,,,\n" +
      "t2,T0001,,bob,claim_encoding,rejected,already_locked,,,,\n",
  );
  assert.equal(parseHistoryCsv(twice).length, 2);
});

test("appendHistory: creates the header when the table is missing; absent command columns serialise empty", () => {
  const out = appendHistory("", [
    {
      timestamp: "t",
      task_id: "T1",
      subtask_id: "",
      user_id: "u",
      action: "reap",
      outcome: "released",
      detail: "encoding",
    },
  ]);
  assert.match(
    out,
    /^timestamp,task_id,subtask_id,user_id,action,outcome,detail,command,version,input,pr\n/,
  );
  const [row] = parseHistoryCsv(out);
  assert.equal(row.command, "");
  assert.equal(row.input, "");
});

test("appendHistory: adds a newline before appending to a table without one", () => {
  const existing =
    "timestamp,task_id,subtask_id,user_id,action,outcome,detail,command,version,input,pr\n" +
    "t1,T0001,,bob,claim_encoding,accepted,,,,,";
  const out = appendHistory(existing, [
    {
      timestamp: "t2",
      task_id: "T0001",
      subtask_id: "",
      user_id: "bob",
      action: "reap",
      outcome: "released",
      detail: "encoding",
    },
  ]);
  assert.equal(out, existing + "\nt2,T0001,,bob,reap,released,encoding,,,,\n");
});

test("appendHistory: command columns and their JSON input round-trip through CSV quoting", () => {
  const row = {
    timestamp: "2026-07-13T10:00:00Z",
    task_id: "T0001",
    subtask_id: "S0001",
    user_id: "alice",
    action: "claim_validation",
    outcome: "accepted",
    detail: "",
    command: "campaign.claimValidation",
    version: "1",
    input: '{"task_id":"T0001","subtask_id":"S0001"}',
    pr: "12",
  };
  const out = appendHistory("", [row]);
  assert.deepEqual(parseHistoryCsv(out), [row]);
});

test("findRow: distinguishes the task row from subtask rows", () => {
  const { rows } = parseStateCsv(STATE);
  assert.equal(findRow(rows, "T0001", "")!.status, "encoding_required");
  assert.equal(findRow(rows, "T0001", "S0001")!.status, "pending");
  assert.equal(findRow(rows, "T0001", "S9999"), undefined);
});

test("comment.csv: rows round-trip, and appending creates the header when missing", () => {
  const csv =
    "comment_id,task_id,subtask_id,kind,page,measure_start,measure_end,author_id,timestamp,resolved,parent_id,body,fragment\n" +
    'c1,T0001,S0001,fail,12,34,35,carol,t1,,,"Slur missing, see source",\n' +
    "c2,,,comment,3,5,5,dave,t2,,,Old clefs,scores/p2.mei\n";
  const rows = parseCommentCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].task_id, "");
  assert.equal(rows[1].fragment, "scores/p2.mei");
  assert.equal(rows[0].kind, "fail");
  assert.equal(rows[0].measure_end, "35");
  assert.equal(rows[0].body, "Slur missing, see source");
  assert.equal(serializeCommentCsv(rows), csv);
  const appended = appendComments("", rows);
  assert.equal(appended, csv);
  assert.equal(parseCommentCsv(appendComments(csv, rows)).length, 4);
  // A table written before the fragment column reads it as empty.
  const older = parseCommentCsv(
    "comment_id,task_id,subtask_id,kind,page,measure_start,measure_end,author_id,timestamp,resolved,parent_id,body\n" +
      "c1,T0001,,comment,,,,carol,t1,,,Hello\n",
  );
  assert.equal(older[0].body, "Hello");
  assert.equal(older[0].fragment, "");
});

test("isPassVerdict: only a complete pass cell is a verdict", () => {
  assert.equal(isPassVerdict("pass|alice|t"), true);
  assert.equal(isPassVerdict("fail|alice|t"), false);
  assert.equal(isPassVerdict(""), false);
  assert.equal(isPassVerdict("pass"), false);
  assert.equal(isPassVerdict("pass||t"), false);
  assert.equal(isPassVerdict("pass|alice|"), false);
  assert.equal(isPassVerdict("pass|alice|t|extra"), false);
  assert.equal(isPassVerdict("pending|alice|t"), false);
});

test("configPieces: reads the pieces configToYaml writes, in order", () => {
  const yaml = configToYaml(
    buildCampaignConfig(
      {
        name: "campaign",
        title: "",
        description: "",
        license: "CC-BY-4.0",
        sourceHeader: { title: "", composer: "", publisher: "", date: "" },
        images: [],
        rightsAcknowledged: "",
        pieces: [
          {
            id: "piece-01",
            kind: "facsimile",
            path: "pieces/piece-01/score.mei",
            zones: [{ surface: 1, ulx: 0, uly: 0, lrx: 10, lry: 10 }],
            header: { title: "Prelude", composer: "Anon." },
          },
          {
            id: "piece-02",
            kind: "facsimile",
            path: "pieces/piece-02/score.mei",
            zones: [],
            header: { title: "", composer: "" },
          },
        ],
      },
      "instigator",
      {
        central_repository: "org/automation",
        ref: "main",
        path: ".github/workflows/x.yml",
      },
      1,
    ),
  );

  assert.deepEqual(configPieces(yaml), [
    { id: "piece-01", path: "pieces/piece-01/score.mei", title: "Prelude" },
    { id: "piece-02", path: "pieces/piece-02/score.mei", title: "" },
  ]);
  assert.deepEqual(
    configPieces('pieces: []\nfragmentation:\n  strategy: "by-piece"\n'),
    [],
  );
  assert.deepEqual(configPieces(null), []);
});

test("configPieceRegions and configPageAddresses map to the score pages by image", () => {
  const yaml = configToYaml(
    buildCampaignConfig(
      {
        name: "campaign",
        title: "",
        description: "",
        license: "CC-BY-4.0",
        sourceHeader: { title: "", composer: "", publisher: "", date: "" },
        images: [
          "sources/img/01.jpg",
          "sources/img/02.jpg",
          "sources/img/03.jpg",
        ],
        iiif: ["", "https://iiif.example/img/2", "https://iiif.example/img/3"],
        rightsAcknowledged: "",
        pieces: [
          {
            id: "piece-01",
            kind: "facsimile",
            path: "sources/piece-01/score.mei",
            zones: [{ surface: 1, ulx: 0, uly: 0, lrx: 10, lry: 10 }],
            header: { title: "", composer: "" },
          },
          {
            id: "piece-02",
            kind: "facsimile",
            path: "sources/piece-02/score.mei",
            zones: [
              { surface: 2, ulx: 1, uly: 2, lrx: 30, lry: 40 },
              { surface: 3, ulx: 5, uly: 6, lrx: 70, lry: 80 },
            ],
            header: { title: "", composer: "" },
          },
        ],
      },
      "instigator",
      {
        central_repository: "org/automation",
        ref: "main",
        path: ".github/workflows/x.yml",
      },
      1,
    ),
  );
  assert.deepEqual(
    configPieceRegions(yaml, "sources/piece-02/score.mei", [
      "sources/img/02.jpg",
      "sources/img/03.jpg",
    ]),
    [
      [{ ulx: 1, uly: 2, lrx: 30, lry: 40 }],
      [{ ulx: 5, uly: 6, lrx: 70, lry: 80 }],
    ],
  );
  // The IIIF address of each page's image, by the same list.
  assert.deepEqual(
    configPageAddresses(yaml, [
      "sources/img/03.jpg",
      "sources/img/01.jpg",
      "sources/img/02.jpg",
      "sources/img/99.jpg",
      null,
    ]),
    [
      "https://iiif.example/img/3",
      null,
      "https://iiif.example/img/2",
      null,
      null,
    ],
  );
  assert.deepEqual(
    configPageAddresses(yaml.replace(/ {2}iiif:\n( {4}- .*\n)+/, ""), [
      "sources/img/02.jpg",
    ]),
    [null],
  );
  // A page the piece has no region on, and an unknown piece, get none.
  assert.deepEqual(
    configPieceRegions(yaml, "sources/piece-01/score.mei", [
      "sources/img/01.jpg",
      null,
    ]),
    [[{ ulx: 0, uly: 0, lrx: 10, lry: 10 }], []],
  );
  assert.deepEqual(configPieceRegions(yaml, "other/score.mei", [null]), [[]]);
});

test("passThresholdOf: reads the config value, capped by the slot count", () => {
  assert.equal(passThresholdOf("validation:\n  pass_threshold: 2\n", 3), 2);
  assert.equal(passThresholdOf("validation:\n  pass_threshold: 5\n", 2), 2);
});

test("passThresholdOf: defaults to the slot count when the key is absent", () => {
  assert.equal(passThresholdOf(null, 3), 3);
  assert.equal(passThresholdOf("", 1), 1);
  assert.equal(passThresholdOf(null, 0), 1);
});

test("clipTitle keeps short titles and cuts long ones at a word", () => {
  assert.equal(clipTitle("Blume und Duft"), "Blume und Duft");
  const long =
    "Blume und Duft is a very beautiful piece with an unusually long title.";
  const clipped = clipTitle(long);
  assert.equal(clipped, "Blume und Duft is a very beautiful…");
  assert.ok(clipped.length <= 40);
  assert.equal(clipTitle("x".repeat(60), 10), "xxxxxxxxx…");
});
