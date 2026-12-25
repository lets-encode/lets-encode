// Lets a test import a `.svelte.ts` module, and what the module script of a
// component exports: its runes are compiled for the browser, and Svelte is
// resolved to its browser build, whose effects run without a DOM. The public
// environment SvelteKit provides is empty, and its navigation goes nowhere.
// Import it before such a module, which is then imported with import().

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

// Node has no locks between tabs. One held is refused, as with ifAvailable.
const heldLocks = new Set<string>();
Object.defineProperty(navigator, "locks", {
  configurable: true,
  value: {
    request: async (
      name: string,
      _options: object,
      work: (lock: object | null) => unknown,
    ) => {
      if (heldLocks.has(name)) return work(null);
      heldLocks.add(name);
      try {
        return await work({ name });
      } finally {
        heldLocks.delete(name);
      }
    },
  },
});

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
    // The forge client is globalThis.forge where a test sets one beforehand.
    if (specifier === "./forge/index.ts" && "forge" in globalThis)
      return {
        url: "data:text/javascript,export const createForge = () => globalThis.forge",
        shortCircuit: true,
      };
    const resolved = next(specifier, context);
    // A module imported with "?tab=2" and all it imports from the app are a
    // second instance of their own, as in another tab of the browser.
    const tab = /\?tab=.*$/.exec(context.parentURL ?? "")?.[0];
    return tab && /\/src\/lib\/[^?]*$/.test(resolved.url)
      ? { ...resolved, url: resolved.url + tab }
      : resolved;
  },
  load(url, context, next) {
    const [path] = url.split("?");
    if (!/\.svelte(\.ts)?$/.test(path)) return next(url, context);
    const filename = fileURLToPath(path);
    const file = readFileSync(filename, "utf8");
    // Of a component only what its module script exports.
    const source = path.endsWith(".svelte")
      ? (/<script[^>]*\bmodule\b[^>]*>([\s\S]*?)<\/script>/.exec(file)?.[1] ??
        "")
      : file;
    const { outputText } = ts.transpileModule(source, {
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
