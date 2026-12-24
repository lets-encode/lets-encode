// The upload check on the ten encodings of the segmentation test set, which
// lies beside the repository and is not part of it. Run by hand:
//   npm run test:encodings
// All ten are usable; the two in MEI 4.0.1 are converted without a loss. The
// report finds no fault in any: what it notes are the credits of the header,
// and what the platform does not keep. Each file is checked in a worker of its
// own, four at a time.

// The type of the `?url` import in prepare-images.ts, for check:scripts.
/// <reference types="vite/client" />

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from "node:worker_threads";
import { encodingReport } from "../src/lib/encoding-report.ts";
import {
  prepareCandidates,
  type EncodingSource,
} from "../src/lib/prepare-images.ts";

const SET = new URL("../../segmentation-test-set/ssv/", import.meta.url);
const textOf = (name: string) =>
  readFileSync(new URL(`${name}/${name}.mei`, SET), "utf8");

if (!isMainThread) {
  const { encodings } = await prepareCandidates([
    new File([textOf(workerData)], `${workerData}.mei`),
  ]);
  parentPort!.postMessage(encodings[0]);
} else {
  const names = readdirSync(SET, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? [entry.name] : [],
  );

  test("the test set holds ten encodings", () => {
    assert.equal(names.length, 10);
  });

  // A worker does not take over the TypeScript loader the tests run with.
  const inWorker = `import("tsx/esm/api").then(({ register }) => {
    register();
    return import(${JSON.stringify(import.meta.url)});
  });`;

  describe("each is accepted", { concurrency: 4 }, () => {
    for (const name of names)
      test(name, async () => {
        const worker = new Worker(inWorker, { eval: true, workerData: name });
        // A refusal is thrown in the worker and rejects here.
        const [{ mei, warning }] = (await once(worker, "message")) as [
          EncodingSource,
        ];
        const text = textOf(name);
        if (/meiversion="4/.test(text)) {
          assert.equal(
            warning,
            "Converted from MEI 4.0.1 to the current version.",
          );
          const count = (xml: string) =>
            xml.match(/<(note|rest|dynam)\b/g)!.length;
          assert.equal(count(mei), count(text));
        } else {
          assert.equal(warning, undefined);
          assert.equal(mei, text);
        }
        const { check } = encodingReport(mei, []);
        assert.equal(check.length, 1);
        assert.match(check[0].text, /credits in the file's header/);
      });
  });
}
