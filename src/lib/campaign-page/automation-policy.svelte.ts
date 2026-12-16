// GitHub starts the campaign workflow for a pull request only where the
// repository has an Actions policy that allows the event. A campaign without
// it gets it when a user who manages the campaign opens the page; the notice
// shows only where adding it failed.
//
// Constructed during a component's initialisation: the effect runs for the
// component's lifetime.

import { untrack } from "svelte";
import { forge } from "../auth.svelte.ts";

export class AutomationPolicy {
  #owner: () => string;
  #repo: () => string;

  /** Why the setting could not be added; "" when it is there or not checked. */
  error = $state("");
  busy = $state(false);

  /** `check` is whether to read the setting: the user manages a public campaign. */
  constructor(owner: () => string, repo: () => string, check: () => boolean) {
    this.#owner = owner;
    this.#repo = repo;
    $effect(() => {
      this.error = "";
      // add() reads and writes `busy`, which must not re-run this effect.
      if (check() && owner() && repo()) untrack(() => void this.add());
    });
  }

  async add() {
    const f = forge();
    if (!f || this.busy) return;
    const at = { owner: this.#owner(), repo: this.#repo() };
    this.busy = true;
    let error = "";
    try {
      // null: the user may not read the repository's policies, so cannot add one.
      if ((await f.hasAutomationPolicy(at.owner, at.repo)) === false)
        await f.ensureAutomationPolicy(at.owner, at.repo);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      this.busy = false;
    }
    if (at.owner === this.#owner() && at.repo === this.#repo())
      this.error = error;
  }
}
