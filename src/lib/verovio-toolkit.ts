// The Verovio toolkit alone. verovio-render.ts, which draws with it, needs a
// document; this module does not.

import type { VerovioToolkit } from "verovio/esm";

/**
 * A toolkit of its own, for work that loads documents while the shared one
 * may hold a score preview's: a toolkit holds one loaded document.
 */
export async function createToolkit(): Promise<VerovioToolkit> {
  const [{ default: createVerovioModule }, { VerovioToolkit }] =
    await Promise.all([import("verovio/wasm"), import("verovio/esm")]);
  return new VerovioToolkit(await createVerovioModule());
}
