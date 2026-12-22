import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildCampaignConfig,
  configToYaml,
  buildTaskCsv,
  buildStateCsv,
  buildLockCsv,
  buildHistoryCsv,
  buildCampaignReadme,
  assertSupported,
  planTasks,
  piecePath,
  type CampaignFields,
  type ConfigPiece,
} from "../campaign-init.ts";

/** A facsimile piece covering whole pages, as the wizard would emit it. */
function facsimile(id: string, surfaces: number[], title = ""): ConfigPiece {
  return {
    id,
    kind: "facsimile",
    path: piecePath(id),
    zones: surfaces.map((surface) => ({
      surface,
      ulx: 0,
      uly: 0,
      lrx: 100,
      lry: 100,
    })),
    header: { title, composer: "" },
  };
}

// The wizard's fields for the worked example (one-note test case; DESIGN.md §6).
const WORKED_EXAMPLE_FIELDS = {
  name: "test-campaign-one-note",
  title: "Test Campaign — One Note",
  description: "Smallest possible campaign for end-to-end testing.",
  language: "en",
  license: "CC-BY-4.0",
  sourceHeader: { title: "", composer: "Anonymous", publisher: "", date: "" },
  pieces: [facsimile("piece-01", [1])],
};

// The central automation pointer, as the deployment config would supply it.
const AUTOMATION = {
  central_repository: "lets-encode/lets-encode",
  ref: "main",
  path: "scripts/coordinator.ts",
};

// The created repo's numeric id, as createRepoFromTemplate would return it.
const REPO_ID = 424242;

// The fields the wizard always passes, empty.
const BLANK_FIELDS: CampaignFields = {
  name: "",
  title: "",
  description: "",
  license: "CC-BY-4.0",
  sourceHeader: { title: "", composer: "", publisher: "", date: "" },
  images: [],
  rightsAcknowledged: "",
  pieces: [],
};

const build = (fields: Partial<CampaignFields> = {}) =>
  buildCampaignConfig(
    { ...BLANK_FIELDS, ...fields },
    "test-instigator",
    AUTOMATION,
    REPO_ID,
  );

test("buildCampaignConfig: instigator + repo_id come from args; defaults fill the rest", () => {
  const config = build({ title: "T", pieces: [facsimile("piece-01", [1])] });
  assert.equal(config.schema_version, 3);
  assert.equal(config.campaign.instigator, "test-instigator");
  assert.equal(config.campaign.repo_id, REPO_ID);
  assert.equal(config.automation.central_repository, "lets-encode/lets-encode");
  assert.equal(config.fragmentation.strategy, "by-piece");
  assert.equal(config.fragmentation.division, "page");
  assert.equal(config.validation.required_validations, 1);
  assert.equal("allow_self_validation" in config.validation, false);
  assert.equal(config.locking.stale_after_minutes, 1440);
  assert.equal(config.locking.max_claims_per_person, 10);
  assert.doesNotThrow(() => assertSupported(config));
});

test("buildCampaignReadme: titles the README and links the site and the campaign page", () => {
  const readme = buildCampaignReadme(
    build({ name: "songs", title: "Songbook" }),
    "https://example.org/",
    "https://example.org/songs",
  );
  assert.match(readme, /^# Songbook\n/);
  assert.match(readme, /\[Let's Encode\]\(https:\/\/example\.org\/\)/);
  assert.match(readme, /\[campaign page\]\(https:\/\/example\.org\/songs\)/);
  assert.match(
    buildCampaignReadme(build({ name: "songs" }), "", ""),
    /^# songs\n/,
  );
});

test("configToYaml: matches the worked example", () => {
  assert.equal(
    configToYaml(build(WORKED_EXAMPLE_FIELDS)),
    "schema_version: 3\n" +
      "campaign:\n" +
      '  name: "test-campaign-one-note"\n' +
      '  title: "Test Campaign — One Note"\n' +
      '  description: "Smallest possible campaign for end-to-end testing."\n' +
      '  instigator: "test-instigator"\n' +
      "  repo_id: 424242\n" +
      '  language: "en"\n' +
      '  license: "CC-BY-4.0"\n' +
      "automation:\n" +
      '  central_repository: "lets-encode/lets-encode"\n' +
      '  ref: "main"\n' +
      '  path: "scripts/coordinator.ts"\n' +
      "source:\n" +
      '  kind: "facsimile"\n' +
      "  images: []\n" +
      "  header:\n" +
      '    title: ""\n' +
      '    composer: "Anonymous"\n' +
      '    publisher: ""\n' +
      '    date: ""\n' +
      '  rights_acknowledged: ""\n' +
      "pieces:\n" +
      '  - id: "piece-01"\n' +
      '    kind: "facsimile"\n' +
      '    path: "sources/piece-01/score.mei"\n' +
      "    zones:\n" +
      "      - { surface: 1, ulx: 0, uly: 0, lrx: 100, lry: 100 }\n" +
      "    header:\n" +
      '      title: ""\n' +
      '      composer: ""\n' +
      "fragmentation:\n" +
      '  strategy: "by-piece"\n' +
      '  division: "page"\n' +
      "validation:\n" +
      "  required_validations: 1\n" +
      "  pass_threshold: 1\n" +
      "locking:\n" +
      "  stale_after_minutes: 1440\n" +
      "  max_claims_per_person: 10\n",
  );
});

test("configToYaml: committed images and the rights acknowledgement are recorded", () => {
  const yaml = configToYaml(
    build({
      images: ["sources/img/01.jpg", "sources/img/02.jpg"],
      rightsAcknowledged: "v1",
      pieces: [facsimile("piece-01", [])],
    }),
  );
  assert.ok(
    yaml.includes(
      '  images:\n    - "sources/img/01.jpg"\n    - "sources/img/02.jpg"\n',
    ),
  );
  assert.ok(yaml.includes('  rights_acknowledged: "v1"\n'));
  // A piece without regions.
  assert.ok(yaml.includes("    zones: []\n"));
  assert.ok(!yaml.includes("iiif"), "no address, no list");
});

test("configToYaml: the IIIF addresses stand beside the images they belong to", () => {
  const fields = {
    images: ["sources/img/01.jpg", "sources/img/02.jpg"],
    pieces: [facsimile("piece-01", [])],
  };
  const yaml = (iiif: string[]) => configToYaml(build({ ...fields, iiif }));
  assert.ok(
    yaml(["", "https://iiif.example/img/2"]).includes(
      '    - "sources/img/02.jpg"\n  iiif:\n    - ""\n    - "https://iiif.example/img/2"\n  header:\n',
    ),
  );
  assert.equal(yaml(["", ""]), configToYaml(build(fields)));
});

test("one facsimile piece: the measure pre-task, then setup, then its page task", () => {
  const config = build(WORKED_EXAMPLE_FIELDS);
  assert.equal(
    buildTaskCsv(config),
    "task_id,subtask_id,fragment,locator,allowlist,blocklist,depends_on\n" +
      "P0001,,sources/piece-01/score.mei,measure-zones,,,\n" +
      "P0001,S0001,sources/piece-01/score.mei,measure-zones,,,\n" +
      "P0002,,sources/piece-01/score.mei,score-setup,,,P0001\n" +
      "P0002,S0001,sources/piece-01/score.mei,score-setup,,,\n" +
      "T0001,,sources/piece-01/score.mei,surface-1,,,P0002\n" +
      "T0001,S0001,sources/piece-01/score.mei,surface-1,,,\n",
  );
  assert.equal(
    buildStateCsv(config),
    "task_id,subtask_id,status,encoder,encoded_at,validate_status_1\n" +
      "P0001,,encoding_required,,,\n" +
      "P0001,S0001,pending,,,\n" +
      "P0002,,encoding_required,,,\n" +
      "P0002,S0001,pending,,,\n" +
      "T0001,,encoding_required,,,\n" +
      "T0001,S0001,pending,,,\n",
  );
});

test("configToYaml: the tasks step's values are recorded", () => {
  const yaml = configToYaml(
    build({
      pieces: [facsimile("piece-01", [1])],
      required_validations: 2,
      pass_threshold: 2,
      allow_self_validation: true,
    }),
  );
  assert.ok(
    yaml.includes(
      'fragmentation:\n  strategy: "by-piece"\n  division: "page"\n' +
        "validation:\n  required_validations: 2\n  pass_threshold: 2\n" +
        "  allow_self_validation: true\nlocking:\n",
    ),
  );
  const config = build({ pieces: [facsimile("piece-01", [1])] });
  config.fragmentation.division = "part" as never;
  assert.throws(() => configToYaml(config), /Unsupported division/);
});

/** A planned task as a one-line row: id, fragment, locator, depends_on. */
const brief = (task: ReturnType<typeof planTasks>[number]) => [
  task.id,
  task.fragment,
  task.locator,
  task.dependsOn,
];

test("an omr-instruments piece has no setup task; later pages wait for the first page", () => {
  const piece = {
    ...facsimile("piece-01", [1, 2, 3]),
    preparation: "omr-instruments",
  };
  assert.deepEqual(planTasks(build({ pieces: [piece] })).map(brief), [
    ["P0001", "sources/piece-01/score.mei", "omr-layout", ""],
    ["T0001", "sources/piece-01/score.mei", "surface-1", "P0001"],
    ["T0002", "sources/piece-01/score.mei", "surface-2", "T0001"],
    ["T0003", "sources/piece-01/score.mei", "surface-3", "T0001"],
  ]);
});

test("a piece starting from an uploaded encoding gets the alignment between its measure task and its setup", () => {
  const piece = {
    ...facsimile("piece-01", [1, 2]),
    encoding: "sources/piece-01/upload.mei",
  };
  assert.deepEqual(planTasks(build({ pieces: [piece] })).map(brief), [
    ["P0001", "sources/piece-01/score.mei", "measure-zones", ""],
    ["P0002", "sources/piece-01/score.mei", "encoding-align", "P0001"],
    ["P0003", "sources/piece-01/score.mei", "score-setup", "P0002"],
    ["T0001", "sources/piece-01/score.mei", "surface-1", "P0003"],
    ["T0002", "sources/piece-01/score.mei", "surface-2", "P0003"],
  ]);
  assert.match(
    configToYaml(build({ pieces: [piece] })),
    /\n {4}encoding: "sources\/piece-01\/upload\.mei"\n/,
  );
});

test("a piece that starts from an encoding cannot be prepared by OMR", () => {
  assert.throws(
    () =>
      configToYaml(
        build({
          pieces: [
            {
              ...facsimile("piece-01", [1]),
              preparation: "omr-instruments",
              encoding: "sources/x.mei",
            },
          ],
        }),
      ),
    /cannot be prepared by OMR/,
  );
});

test("omr-instruments page chains start at each piece's own first page task", () => {
  const first = {
    ...facsimile("piece-01", [1, 2]),
    preparation: "omr-instruments",
  };
  const second = {
    ...facsimile("piece-02", [3, 4]),
    preparation: "omr-instruments",
  };
  assert.deepEqual(
    planTasks(build({ pieces: [first, second] }))
      .filter((task) => task.id.startsWith("T"))
      .map((task) => [task.id, task.dependsOn]),
    [
      ["T0001", "P0001"],
      ["T0002", "T0001"],
      ["T0003", "P0002"],
      ["T0004", "T0003"],
    ],
  );
});

test("an OMR piece starting after the source's first page numbers its page tasks from 1", () => {
  const piece = { ...facsimile("piece-01", [2, 3, 4]), preparation: "omr" };
  assert.deepEqual(
    planTasks(build({ pieces: [piece] }))
      .filter((task) => task.id.startsWith("T"))
      .map((task) => task.locator),
    ["surface-1", "surface-2", "surface-3"],
  );
});

test("configToYaml: a facsimile piece records its preparation", () => {
  const yaml = configToYaml(
    build({
      pieces: [
        { ...facsimile("piece-01", [1]), preparation: "omr-instruments" },
      ],
    }),
  );
  assert.match(
    yaml,
    /    kind: "facsimile"\n    preparation: "omr-instruments"\n    path: /,
  );
});

test("measured pages, not covered pages, decide the page tasks", () => {
  const config = build({ pieces: [facsimile("piece-01", [1, 2, 3])] });
  // The detector found measures only on pages 1 and 3.
  assert.deepEqual(
    buildTaskCsv(config, { "piece-01": [1, 3] })
      .split("\n")
      .filter((line) => /^T\d+,,/.test(line))
      .map((line) => line.split(",")[3]),
    ["surface-1", "surface-3"],
  );
});

test("a facsimile piece with no measured page falls back to one whole-file task", () => {
  const config = build({ pieces: [facsimile("piece-01", [])] });
  assert.deepEqual(planTasks(config).map(brief), [
    ["P0001", "sources/piece-01/score.mei", "measure-zones", ""],
    ["P0002", "sources/piece-01/score.mei", "score-setup", "P0001"],
    ["T0001", "sources/piece-01/score.mei", "", "P0002"],
  ]);
});

test("several pieces: ids stay unique and every task addresses its own piece", () => {
  const config = build({
    pieces: [
      facsimile("piece-01", [1, 2]),
      facsimile("piece-02", []),
      facsimile("piece-03", [2, 3]),
    ],
  });
  assert.deepEqual(planTasks(config).map(brief), [
    ["P0001", "sources/piece-01/score.mei", "measure-zones", ""],
    ["P0002", "sources/piece-01/score.mei", "score-setup", "P0001"],
    ["T0001", "sources/piece-01/score.mei", "surface-1", "P0002"],
    ["T0002", "sources/piece-01/score.mei", "surface-2", "P0002"],
    // A piece without pages: one whole-file task after its pre-tasks.
    ["P0003", "sources/piece-02/score.mei", "measure-zones", ""],
    ["P0004", "sources/piece-02/score.mei", "score-setup", "P0003"],
    ["T0003", "sources/piece-02/score.mei", "", "P0004"],
    ["P0005", "sources/piece-03/score.mei", "measure-zones", ""],
    ["P0006", "sources/piece-03/score.mei", "score-setup", "P0005"],
    ["T0004", "sources/piece-03/score.mei", "surface-1", "P0006"],
    ["T0005", "sources/piece-03/score.mei", "surface-2", "P0006"],
  ]);
});

test("two pieces may share a page without sharing a task", () => {
  const config = build({
    pieces: [facsimile("piece-01", [2]), facsimile("piece-02", [2])],
  });
  const planned = planTasks(config);
  // Source page 2 is each piece's own first page.
  const onPageTwo = planned.filter((task) => task.locator === "surface-1");
  assert.equal(onPageTwo.length, 2);
  assert.deepEqual(
    onPageTwo.map((task) => task.fragment),
    ["sources/piece-01/score.mei", "sources/piece-02/score.mei"],
  );
});

test("the state table mirrors the task table row for row", () => {
  const config = build({
    pieces: [
      facsimile("piece-01", [1, 2]),
      facsimile("piece-02", []),
      facsimile("piece-03", [3]),
    ],
  });
  const ids = (csv: string) =>
    csv
      .trim()
      .split("\n")
      .slice(1)
      .map((line) => line.split(",").slice(0, 2).join(","));
  assert.deepEqual(ids(buildStateCsv(config)), ids(buildTaskCsv(config)));
});

test("lock.csv and history.csv are header-only", () => {
  assert.equal(
    buildLockCsv(),
    "task_id,subtask_id,user_id,timestamp,kind,expires\n",
  );
  assert.equal(
    buildHistoryCsv(),
    "timestamp,task_id,subtask_id,user_id,action,outcome,detail,command,version,input,pr\n",
  );
});

test("buildStateCsv: required_validations controls the validate_status columns", () => {
  const config = build({
    required_validations: 3,
    pieces: [facsimile("piece-01", [1])],
  });
  assert.equal(
    buildStateCsv(config),
    "task_id,subtask_id,status,encoder,encoded_at,validate_status_1,validate_status_2,validate_status_3\n" +
      "P0001,,encoding_required,,,,,\n" +
      "P0001,S0001,pending,,,,,\n" +
      "P0002,,encoding_required,,,,,\n" +
      "P0002,S0001,pending,,,,,\n" +
      "T0001,,encoding_required,,,,,\n" +
      "T0001,S0001,pending,,,,,\n",
  );
});

test("configToYaml: YAML-sensitive characters are escaped", () => {
  const config = build({
    title: 'A "quoted" \\ title\nsecond line',
    pieces: [facsimile("piece-01", [1])],
  });
  assert.ok(
    configToYaml(config).includes(
      '  title: "A \\"quoted\\" \\\\ title\\nsecond line"\n',
    ),
  );
});

test("assertSupported: rejects unsupported piece shapes", () => {
  // configToYaml runs the same check before serialising.
  assert.throws(
    () => configToYaml(build({ pieces: [] })),
    /at least one piece/,
  );

  const unsupportedKind = build({ pieces: [facsimile("piece-01", [1])] });
  unsupportedKind.pieces[0].kind = "musicxml";
  assert.throws(() => assertSupported(unsupportedKind), /piece kind/);

  const unsupportedPreparation = build({
    pieces: [{ ...facsimile("piece-01", [1]), preparation: "guesswork" }],
  });
  assert.throws(
    () => assertSupported(unsupportedPreparation),
    /piece preparation/,
  );

  // A shared path would make a submission ambiguous: the coordinator resolves
  // a task by its fragment path alone.
  const clashing = build({
    pieces: [facsimile("piece-01", [1]), facsimile("piece-02", [2])],
  });
  clashing.pieces[1].path = clashing.pieces[0].path;
  assert.throws(() => assertSupported(clashing), /distinct path/);
});

test("buildCampaignConfig: the division comes from the fields, 'page' without one", () => {
  const pieces = [facsimile("piece-01", [1])];
  assert.equal(build({ pieces }).fragmentation.division, "page");
  assert.equal(
    build({ pieces, division: "page" }).fragmentation.division,
    "page",
  );
  const config = build({ pieces, division: "segment" });
  assert.equal(config.fragmentation.division, "segment");
  assert.ok(
    configToYaml(config).includes(
      'fragmentation:\n  strategy: "by-piece"\n  division: "segment"\n',
    ),
  );
});

test("divided by segment: per piece the measure correction and the segmentation, nothing else", () => {
  const one = build({
    division: "segment",
    pieces: [facsimile("piece-01", [1, 2])],
  });
  assert.equal(
    buildTaskCsv(one),
    "task_id,subtask_id,fragment,locator,allowlist,blocklist,depends_on\n" +
      "P0001,,sources/piece-01/score.mei,measure-zones,,,\n" +
      "P0001,S0001,sources/piece-01/score.mei,measure-zones,,,\n" +
      "P0002,,sources/piece-01/score.mei,segmentation,,,P0001\n" +
      "P0002,S0001,sources/piece-01/score.mei,segmentation,,,\n",
  );
  assert.equal(
    buildStateCsv(one),
    "task_id,subtask_id,status,encoder,encoded_at,validate_status_1\n" +
      "P0001,,encoding_required,,,\n" +
      "P0001,S0001,pending,,,\n" +
      "P0002,,encoding_required,,,\n" +
      "P0002,S0001,pending,,,\n",
  );
  const two = build({
    division: "segment",
    pieces: [facsimile("piece-01", [1, 2]), facsimile("piece-02", [])],
  });
  const plan = planTasks(two);
  assert.deepEqual(plan.map(brief), [
    ["P0001", "sources/piece-01/score.mei", "measure-zones", ""],
    ["P0002", "sources/piece-01/score.mei", "segmentation", "P0001"],
    ["P0003", "sources/piece-02/score.mei", "measure-zones", ""],
    ["P0004", "sources/piece-02/score.mei", "segmentation", "P0003"],
  ]);
  assert.equal(new Set(plan.map((t) => t.id)).size, plan.length);
  // The same pieces divided by page plan as before.
  assert.deepEqual(
    planTasks({ ...two, fragmentation: { division: "page" } }),
    planTasks({ pieces: two.pieces }),
  );
});

test("divided by segment: a piece prepared by OMR gets its staff layout and staff naming after its segmentation", () => {
  const omr = build({
    division: "segment",
    pieces: [
      facsimile("piece-01", [1]),
      { ...facsimile("piece-02", [2]), preparation: "omr-instruments" },
    ],
  });
  assert.doesNotThrow(() => assertSupported(omr));
  assert.deepEqual(
    planTasks(omr).map((t) => [t.id, t.locator, t.dependsOn]),
    [
      ["P0001", "measure-zones", ""],
      ["P0002", "segmentation", "P0001"],
      ["P0003", "measure-zones", ""],
      ["P0004", "segmentation", "P0003"],
      ["P0005", "staff-layout", "P0004"],
      ["P0006", "staff-naming", "P0005"],
    ],
  );
});

test("divided by segment: a piece starting from an encoding is aligned before its segmentation", () => {
  const config = build({
    division: "segment",
    pieces: [
      { ...facsimile("piece-01", [1]), encoding: "sources/x.mei" },
      facsimile("piece-02", [2]),
    ],
  });
  assert.doesNotThrow(() => assertSupported(config));
  assert.deepEqual(
    planTasks(config).map((t) => [t.id, t.locator, t.dependsOn]),
    [
      ["P0001", "measure-zones", ""],
      ["P0002", "encoding-align", "P0001"],
      ["P0003", "segmentation", "P0002"],
      ["P0004", "measure-zones", ""],
      ["P0005", "segmentation", "P0004"],
    ],
  );
});
