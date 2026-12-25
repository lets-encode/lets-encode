import { test } from "node:test";
import assert from "node:assert/strict";

import {
  keptImageUrls,
  resolveFacsimileImageUrls,
  resolveRepoRelativeTarget,
} from "../facsimile-images.ts";

test("graphic targets resolve relative to the MEI fragment", () => {
  assert.equal(
    resolveRepoRelativeTarget("sources/score.mei", "img/page-001.jpg"),
    "sources/img/page-001.jpg",
  );
  assert.equal(
    resolveRepoRelativeTarget("scores/work/score.mei", "../img/page.jpg"),
    "scores/img/page.jpg",
  );
  assert.equal(
    resolveRepoRelativeTarget("sources/score.mei", "../../outside.jpg"),
    null,
  );
  assert.equal(
    resolveRepoRelativeTarget("sources/score.mei", "/absolute.jpg"),
    null,
  );
  assert.equal(
    resolveRepoRelativeTarget("sources/score.mei", "//example.org/page.jpg"),
    null,
  );
  assert.equal(
    resolveRepoRelativeTarget(
      "sources/score.mei",
      "https://example.org/page.jpg",
    ),
    null,
  );
  assert.equal(resolveRepoRelativeTarget("sources/score.mei", ""), null);
});

test("facsimile URLs are read from the targets' actual nested directories", async () => {
  const requested: Array<{ directory: string; ref?: string }> = [];
  const forge = {
    async getDirDownloadUrls(
      _owner: string,
      _repo: string,
      directory: string,
      ref?: string,
    ): Promise<Record<string, string>> {
      requested.push({ directory, ref });
      if (directory === "sources/img") {
        return {
          "page-001.jpg": "https://raw.example/1",
          "page-002.jpg": "https://raw.example/2",
        };
      }
      if (directory === "shared")
        return { "page-003.jpg": "https://raw.example/3" };
      return {};
    },
  };
  const urls = await resolveFacsimileImageUrls(
    forge,
    "owner",
    "repo",
    "sources/score.mei",
    [
      "img/page-001.jpg",
      "img/page-002.jpg",
      "../shared/page-003.jpg",
      "img/missing.jpg",
    ],
    "head-sha",
  );
  assert.deepEqual(requested, [
    { directory: "sources/img", ref: "head-sha" },
    { directory: "shared", ref: "head-sha" },
  ]);
  assert.deepEqual(urls, [
    "https://raw.example/1",
    "https://raw.example/2",
    "https://raw.example/3",
    "",
  ]);
});

test("image addresses are kept per key and renewed at most once a minute", async () => {
  let now = 0;
  let asked = 0;
  const find = async () => [`https://raw.example/1?token=${++asked}`];
  const kept = keptImageUrls(() => now);
  assert.deepEqual(await kept.get("a", find), await kept.get("a", find));
  assert.equal(asked, 1);
  assert.equal(await kept.renew(), null);

  now = 60_000;
  // Images that fail together share one request.
  const [first, second] = await Promise.all([kept.renew(), kept.renew()]);
  assert.deepEqual(first, ["https://raw.example/1?token=2"]);
  assert.deepEqual(second, first);
  assert.deepEqual(await kept.get("a", find), first);
  assert.equal(await kept.renew(), null);

  await kept.get("b", find);
  assert.equal(asked, 3);
});

test("image addresses are asked for again after an incomplete answer or an error", async () => {
  const answers = [[""], new Error("offline"), ["https://raw.example/1"]];
  let asked = 0;
  const find = async () => {
    const answer = answers[asked++];
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const kept = keptImageUrls();
  assert.deepEqual(await kept.get("a", find), [""]);
  await assert.rejects(kept.get("a", find), /offline/);
  assert.deepEqual(await kept.get("a", find), ["https://raw.example/1"]);
  await kept.get("a", find);
  assert.equal(asked, 3);
});
