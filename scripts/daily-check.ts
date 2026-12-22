// Checks once that the two outside services the platform depends on still
// behave as it expects, and exits 1 when one does not.
//
//   GitHub    On a test campaign, claims an open task and gives it back, each
//             as a pull request like the app's. Passes when the campaign
//             automation answers both with an acceptance.
//   Musibot   Reads the pipeline listing, requires the versions pinned in
//             instances-config/services.json, and transcribes one staff image
//             with the pinned staff pipeline.
//   Musibot   Uploads a file of the size the app reduces page images to, which
//   uploads   must be accepted, and one a byte larger. While the larger one is
//             refused the check passes; once it is accepted, a line starting
//             with NOTICE names the largest size accepted.
//
// The staff image scripts/daily-check-staff.jpg is the first staff of page 2
// of Wellcome Collection b13047450.
//
// Env: GH_TOKEN — a token of the test account, which must be able to push to
//      the campaign repository. MUSIBOT_TOKEN — a Musibot API token.
// Usage: GH_TOKEN=... MUSIBOT_TOKEN=... node --import tsx scripts/daily-check.ts <owner>/<repo>

import { readFileSync } from "node:fs";
import {
  LOCK_PATH,
  STATE_PATH,
  parseLockCsv,
  parseStateCsv,
  serializeLockCsv,
} from "../src/lib/campaign-tables.ts";
import type { LockRow } from "../src/lib/campaign-tables.ts";
import { OMR_UPLOAD_MAX_BYTES } from "../src/lib/omr-client.ts";
import type { OmrPipeline } from "../src/lib/omr-client.ts";
import { shortId, sleep } from "../src/lib/util.ts";

const GITHUB = "https://api.github.com";
const MUSIBOT = "https://quest.ms.mff.cuni.cz/musibot/api";
// How long the automation may take to answer one pull request.
const VERDICT_WAIT_MS = 6 * 60_000;
const EXECUTION_WAIT_MS = 5 * 60_000;
const MIB = 1024 * 1024;
// Tried in turn once a file over OMR_UPLOAD_MAX_BYTES is accepted. Musibot
// documents a limit of about 30 MB of its own.
const LARGER_UPLOADS_MIB = [2, 5, 10, 20, 30];

const ghToken = process.env.GH_TOKEN ?? "";
const musibotToken = process.env.MUSIBOT_TOKEN ?? "";
const [owner, repo] = (process.argv[2] ?? "").split("/");
if (!ghToken || !musibotToken || !owner || !repo) {
  console.error(
    "Usage: GH_TOKEN=<token> MUSIBOT_TOKEN=<token> node --import tsx scripts/daily-check.ts <owner>/<repo>",
  );
  process.exit(2);
}

async function request(
  url: string,
  token: string,
  method = "GET",
  body?: unknown,
  accept = "application/vnd.github+json",
): Promise<Response> {
  const res = await fetch(url, {
    method,
    headers: {
      Accept: accept,
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok)
    throw new Error(
      `${method} ${url} answered ${res.status}: ${(await res.text()).slice(0, 300)}`,
    );
  return res;
}

// --- GitHub ----------------------------------------------------------------

const gh = async <T>(method: string, path: string, body?: unknown) =>
  (await (
    await request(`${GITHUB}${path}`, ghToken, method, body)
  ).json()) as T;
const at = `/repos/${owner}/${repo}`;

interface Head {
  branch: string;
  sha: string;
}

async function head(): Promise<Head> {
  const { default_branch: branch } = await gh<{ default_branch: string }>(
    "GET",
    at,
  );
  const ref = await gh<{ object: { sha: string } }>(
    "GET",
    `${at}/git/ref/heads/${branch}`,
  );
  return { branch, sha: ref.object.sha };
}

async function fileAt(
  path: string,
  ref: string,
): Promise<{ sha: string; text: string }> {
  const file = await gh<{ sha: string; content: string }>(
    "GET",
    `${at}/contents/${path}?ref=${ref}`,
  );
  return {
    sha: file.sha,
    text: Buffer.from(file.content, "base64").toString("utf8"),
  };
}

// Open a pull request that replaces lock.csv with `rows`, wait for the
// automation's verdict comment and delete the branch. Throws unless the
// verdict is an acceptance.
async function lockPr(
  title: string,
  branchPrefix: string,
  change: (rows: LockRow[]) => LockRow[],
): Promise<void> {
  const base = await head();
  const lock = await fileAt(LOCK_PATH, base.sha);
  const branch = `${branchPrefix}-${shortId()}`;
  await gh("POST", `${at}/git/refs`, {
    ref: `refs/heads/${branch}`,
    sha: base.sha,
  });
  try {
    await gh("PUT", `${at}/contents/${LOCK_PATH}`, {
      message: title,
      content: Buffer.from(
        serializeLockCsv(change(parseLockCsv(lock.text))),
      ).toString("base64"),
      branch,
      sha: lock.sha,
    });
    const pr = await gh<{ number: number; html_url: string }>(
      "POST",
      `${at}/pulls`,
      {
        title,
        head: branch,
        base: base.branch,
        body: "Opened by scripts/daily-check.ts.",
      },
    );
    const opened = Date.now();
    for (;;) {
      const comments = await gh<{ user: { login: string }; body: string }[]>(
        "GET",
        `${at}/issues/${pr.number}/comments`,
      );
      const verdict = comments.find(
        (c) =>
          c.user.login === "github-actions[bot]" && /^[✅❌]/u.test(c.body),
      )?.body;
      if (verdict?.startsWith("✅")) {
        console.log(
          `  ${pr.html_url} accepted after ${Math.round((Date.now() - opened) / 1000)} s`,
        );
        return;
      }
      if (verdict)
        throw new Error(
          `${pr.html_url} was rejected: ${verdict.split("\n")[0]}`,
        );
      if (Date.now() - opened > VERDICT_WAIT_MS) {
        const { workflow_runs: runs } = await gh<{
          workflow_runs: {
            created_at: string;
            status: string;
            conclusion: string | null;
            html_url: string;
          }[];
        }>("GET", `${at}/actions/runs?event=pull_request_target&per_page=5`);
        const run = runs.find((r) => Date.parse(r.created_at) >= opened - 5000);
        throw new Error(
          `${pr.html_url} got no answer within ${VERDICT_WAIT_MS / 60_000} minutes; ` +
            (run
              ? `its run is ${run.conclusion ?? run.status}: ${run.html_url}`
              : "GitHub started no pull_request_target run for it"),
        );
      }
      await sleep(5000);
    }
  } finally {
    await gh("DELETE", `${at}/git/refs/heads/${branch}`).catch(() => {});
  }
}

async function checkGithub(): Promise<void> {
  const viewer = String((await gh<{ id: number }>("GET", "/user")).id);
  const base = await head();
  const locks = parseLockCsv((await fileAt(LOCK_PATH, base.sha)).text);
  const mine = (l: LockRow, task: string) =>
    l.task_id === task && l.subtask_id === "" && l.user_id === viewer;
  // A claim an earlier, interrupted check left behind is given back first.
  let task = locks.find(
    (l) => l.user_id === viewer && l.subtask_id === "",
  )?.task_id;
  if (task) console.log(`  ${task} is still claimed from an earlier check`);
  else {
    const { rows } = parseStateCsv((await fileAt(STATE_PATH, base.sha)).text);
    task = rows.find(
      (r) =>
        r.subtask_id === "" &&
        r.status === "encoding_required" &&
        !locks.some((l) => l.task_id === r.task_id),
    )?.task_id;
    if (!task)
      throw new Error(`${owner}/${repo} has no open, unclaimed task to claim`);
    const claimed = task;
    await lockPr(`Claim ${claimed} (encoding)`, `claim-${claimed}`, (rows) => [
      ...rows,
      {
        task_id: claimed,
        subtask_id: "",
        user_id: viewer,
        timestamp: new Date().toISOString(),
        kind: "encoding",
        expires: "",
      },
    ]);
  }
  const held = task;
  await lockPr(`Abandon ${held} (encoding)`, `release-${held}`, (rows) =>
    rows.filter((l) => !mine(l, held)),
  );
}

// --- Musibot ---------------------------------------------------------------

const mb = async <T>(method: string, path: string, body?: unknown) =>
  (await (
    await request(
      `${MUSIBOT}${path}`,
      musibotToken,
      method,
      body,
      "application/json",
    )
  ).json()) as T;

async function checkMusibot(): Promise<void> {
  const { omr } = JSON.parse(
    readFileSync(
      new URL("../instances-config/services.json", import.meta.url),
      "utf8",
    ),
  ) as { omr: { layoutModel: OmrPipeline; staffPipeline: OmrPipeline } };
  const { pipelines } = await mb<{ pipelines: OmrPipeline[] }>(
    "GET",
    "/pipelines",
  );
  const missing = [omr.layoutModel, omr.staffPipeline].filter(
    (p) => !pipelines.some((l) => l.name === p.name && l.version === p.version),
  );
  if (missing.length)
    throw new Error(
      `Musibot no longer lists ${missing.map((p) => `${p.name} ${p.version}`).join(" and ")}`,
    );
  console.log("  the pinned layout model and staff pipeline are listed");

  const input = "Staves/1/image.jpg";
  const output = "Staves/1/transcription.musicxml";
  const { page_id: page } = await mb<{ page_id: string }>(
    "POST",
    "/musicorpus-pages",
  );
  try {
    const urls = `/musicorpus-pages/${page}/file-urls`;
    const { put } = await mb<{ put: Record<string, string> }>("POST", urls, {
      put: [input],
    });
    const uploaded = await fetch(put[input], {
      method: "PUT",
      body: readFileSync(new URL("daily-check-staff.jpg", import.meta.url)),
    });
    if (!uploaded.ok)
      throw new Error(`The staff image upload answered ${uploaded.status}`);
    const executions = `/musicorpus-pages/${page}/pipeline-executions`;
    const { execution_id: id } = await mb<{ execution_id: number }>(
      "POST",
      executions,
      {
        pipeline_name: omr.staffPipeline.name,
        pipeline_version: omr.staffPipeline.version,
        input: [input],
        parameters: {},
      },
    );
    const started = Date.now();
    let execution: { state: string; error: string | null };
    for (;;) {
      await sleep(2000);
      execution = await mb("GET", `${executions}/${id}`);
      if (execution.state !== "running") break;
      if (Date.now() - started > EXECUTION_WAIT_MS)
        throw new Error(
          `The staff pipeline did not settle within ${EXECUTION_WAIT_MS / 60_000} minutes`,
        );
    }
    if (execution.state !== "completed")
      throw new Error(
        `The staff pipeline ended as ${execution.state}: ${execution.error}`,
      );
    const { get } = await mb<{ get: Record<string, string> }>("POST", urls, {
      get: [output],
    });
    const xml = await (await fetch(get[output])).text();
    if (!xml.includes("<note"))
      throw new Error(`${output} holds no note (${xml.length} characters)`);
    console.log(
      `  ${omr.staffPipeline.name} ${omr.staffPipeline.version} transcribed the staff in ${Math.round((Date.now() - started) / 1000)} s`,
    );
  } finally {
    await mb("DELETE", `/musicorpus-pages/${page}`).catch(() => {});
  }
}

async function checkUploadLimit(): Promise<void> {
  const { page_id: page } = await mb<{ page_id: string }>(
    "POST",
    "/musicorpus-pages",
  );
  try {
    // Uploads `bytes` zero bytes; false when the service refuses the size.
    const accepts = async (bytes: number): Promise<boolean> => {
      const { put } = await mb<{ put: Record<string, string> }>(
        "POST",
        `/musicorpus-pages/${page}/file-urls`,
        { put: ["image.jpg"] },
      );
      const res = await fetch(put["image.jpg"], {
        method: "PUT",
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(120_000),
      });
      if (res.ok) return true;
      if (res.status === 403 || res.status === 413) return false;
      throw new Error(`An upload of ${bytes} bytes answered ${res.status}`);
    };
    const limit = `${OMR_UPLOAD_MAX_BYTES / MIB} MiB`;
    if (!(await accepts(OMR_UPLOAD_MAX_BYTES)))
      throw new Error(
        `An upload of ${limit}, the size the app reduces images to, is refused`,
      );
    if (!(await accepts(OMR_UPLOAD_MAX_BYTES + 1))) {
      console.log(`  uploads over ${limit} are still refused`);
      return;
    }
    let largest = `just over ${limit}`;
    for (const mib of LARGER_UPLOADS_MIB) {
      if (!(await accepts(mib * MIB))) break;
      largest = `${mib} MiB`;
    }
    console.log(
      `  NOTICE uploads over ${limit} are accepted again, the largest tried: ${largest}`,
    );
  } finally {
    await mb("DELETE", `/musicorpus-pages/${page}`).catch(() => {});
  }
}

// ---------------------------------------------------------------------------

let failed = false;
for (const [name, check] of [
  ["GitHub", checkGithub],
  ["Musibot", checkMusibot],
  ["Musibot uploads", checkUploadLimit],
] as const) {
  console.log(`${name}:`);
  try {
    await check();
    console.log(`  PASS`);
  } catch (e) {
    failed = true;
    console.log(`  FAIL ${(e as Error).message}`);
  }
}
process.exit(failed ? 1 : 0);
