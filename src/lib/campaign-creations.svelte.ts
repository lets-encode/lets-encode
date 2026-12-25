// The campaigns being created in this tab, one creation per setup. A creation
// goes on when its page is left, so what it reached is kept here for the
// pages that show it: the wizard's last step, the list of drafts, and the
// dialog for one that stopped (PendingVerdicts.svelte). campaign-finish.svelte.ts
// does the work; this module stays free of its code, since every page loads it.

import { SvelteMap } from "svelte/reactivity";

export interface Creation {
  /** The id of its setup. */
  readonly id: string;
  readonly title: string;
  readonly busy: boolean;
  /** Why it stopped; "" while it has not. */
  readonly problem: string;
  /** It stopped while its step was not shown. */
  unseen: boolean;
}

const creations = new SvelteMap<string, Creation>();

/** The creation of the setup `id`, if there is one. */
export const creationOf = (id: string): Creation | undefined =>
  creations.get(id);

export const keepCreation = (creation: Creation): void =>
  void creations.set(creation.id, creation);

export const forgetCreation = (id: string): void => void creations.delete(id);

/** The creations that stopped while their step was not shown. */
export const stoppedUnseen = (): Creation[] =>
  [...creations.values()].filter((c) => c.unseen && c.problem);

/** The campaigns whose creation ended while its step was not shown, until the
    list of drafts has shown them. */
export const createdElsewhere = $state<{ name: string; title: string }[]>([]);
