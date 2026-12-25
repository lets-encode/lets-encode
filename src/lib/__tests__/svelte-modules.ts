// Lets a test import a `.svelte.ts` module: its runes are compiled for the
// browser, and Svelte is resolved to its browser build, whose effects run
// without a DOM. The public environment SvelteKit provides is empty, and its
// navigation goes nowhere. Import it before such a module, which is then
// imported with import().

import { createRequire, registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compileModule } from "svelte/compiler";
import ts from "typescript";

const svelte = pathToFileURL(
  createRequire(import.meta.url).resolve("svelte/package.json"),
);
const BROWSER_BUILD: Record<string, string> = {
  svelte: "src/index-client.js",
  "svelte/reactivity": "src/reactivity/index-client.js",
};

// The channel between the app's tabs (auth.svelte.ts) would keep a test's
// process from ending.
Reflect.deleteProperty(globalThis, "BroadcastChannel");

registerHooks({
  resolve(specifier, context, next) {
    if (BROWSER_BUILD[specifier])
      return {
        url: new URL(BROWSER_BUILD[specifier], svelte).href,
        shortCircuit: true,
      };
    if (specifier === "$env/dynamic/public")
      return {
        url: "data:text/javascript,export const env = {}",
        shortCircuit: true,
      };
    // Navigations are recorded in globalThis.visited, and none is held back.
    if (specifier === "$app/navigation")
      return {
        url: "data:text/javascript,export const goto = async (to) => void (globalThis.visited ??= []).push(to); export const beforeNavigate = () => {}; export const replaceState = () => {};",
        shortCircuit: true,
      };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.split("?")[0].endsWith(".svelte.ts")) return next(url, context);
    const filename = fileURLToPath(url.split("?")[0]);
    const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: {
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext,
        verbatimModuleSyntax: true,
      },
    });
    const { js } = compileModule(outputText, { filename, generate: "client" });
    return { format: "module", source: js.code, shortCircuit: true };
  },
});
