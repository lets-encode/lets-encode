// An encoding submission whose code cannot be loaded. In a file of its own,
// since a module once imported stays loaded.

import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
import { commands, invoke, setVerdictSink } from "../commands.ts";
import { fakeForge } from "./fake-forge.ts";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith("/submission-assembly.ts"))
      throw new TypeError(
        "Failed to fetch dynamically imported module: https://example.test/a.js",
      );
    return next(specifier, context);
  },
});

test("an encoding whose submission code cannot be loaded is refused with the way to submit it again", async () => {
  const settled = new Promise((resolve) =>
    setVerdictSink({
      begin: () => "test",
      attachPr: () => {},
      settle: (_id, state, message) => resolve({ state, message }),
      recorded: () => {},
    }),
  );
  await invoke(
    commands.submitEncoding,
    { task_id: "T0001" },
    {
      forge: fakeForge({}),
      repoId: 555,
      owner: "campaign-owner",
      repo: "campaign",
      viewer: "9001",
      viewerLogin: "volunteer",
      progress: () => {},
    },
  );
  assert.deepEqual(await settled, {
    state: "rejected",
    message:
      "Nothing was submitted, because the app could not load a part of itself. Your encoding is saved. Reload this page, then open the task in mei-friend and complete it again.",
  });
});
