// A submission whose run was lost stays open until the next clean-up run. When
// a user who manages the campaign opens the page, the app starts that run for
// submissions left open (clean-up.ts). Nothing is shown: a run that could not
// be started leaves them to the scheduled one.
//
// Constructed during a component's initialisation: the effect runs for the
// component's lifetime.

import { untrack } from "svelte";
import { forge } from "../auth.svelte.ts";
import { startCleanUp } from "../clean-up.ts";

export class CleanUpStart {
  /** `may` is whether the user may start a run: they have push access. */
  constructor(owner: () => string, repo: () => string, may: () => boolean) {
    $effect(() => {
      if (!may() || !owner() || !repo()) return;
      const at = { owner: owner(), repo: repo() };
      const f = untrack(forge);
      if (!f) return;
      startCleanUp(f, at.owner, at.repo).then(
        (workflow) => {
          if (workflow) console.log("[clean-up] started", workflow);
        },
        (e) =>
          console.warn(
            "[clean-up] could not be started:",
            (e as Error).message,
          ),
      );
    });
  }
}
