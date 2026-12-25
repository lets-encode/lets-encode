// Score rendering for the previews: one Verovio toolkit per page load, and the
// sanitising every rendered page passes through before it reaches the DOM.
//
// Browser-only — Verovio is a WASM module and DOMPurify needs a document.

import DOMPurify from "dompurify";
import type { VerovioToolkit } from "verovio/esm";
import { withinPage } from "./score-pages.ts";
import { createToolkit } from "./verovio-toolkit.ts";

export { createToolkit };

// Verovio references every SMuFL glyph (noteheads, clefs, rests, meter
// signatures) as <use> pointing into the SVG's own <defs>. DOMPurify's svg
// profile drops <use>, which strips those glyphs while leaving the staff
// lines, stems and barlines, so the tag has to be allowed back.
const SANITIZE_SVG = {
  USE_PROFILES: { svg: true, svgFilters: true },
  ADD_TAGS: ["use"],
  // A rendered score links nowhere; a link's content is kept. A <style>
  // applies to the whole page, so none is kept: Verovio's own rules are in
  // ui.css. Verovio writes no style attributes.
  FORBID_TAGS: ["a", "style"],
  FORBID_ATTR: ["style"],
};
// SVG that an MEI file embeds (<fig><svg>) reaches the output as written, so
// these rules hold for every element. Nothing may load another document: an
// href that is not a fragment is removed, and so is any other attribute with
// a CSS escape or a url() other than url(#id); a <use> left without an href
// goes too. Both href attributes count: SVG 2 browsers follow href, older
// ones xlink:href.
const LOCAL_URL = /^url\(#[\w.:-]+\)$/;
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  for (const attribute of [...node.attributes]) {
    const value = attribute.value;
    const external =
      attribute.localName === "href"
        ? !value.startsWith("#")
        : value.includes("\\") ||
          (/url\(/i.test(value) && !LOCAL_URL.test(value.trim()));
    if (external) node.removeAttribute(attribute.name);
  }
  if (
    node.nodeName.toLowerCase() === "use" &&
    !node.hasAttribute("href") &&
    !node.hasAttribute("xlink:href")
  )
    node.remove();
});

// Verovio is a ~2 MB WASM module — loaded on first preview, then reused. The
// promise is what is cached, so concurrent first calls share one load; a
// failed load is forgotten, so the next call retries it.
let toolkit: VerovioToolkit | null = null;
let loading: Promise<VerovioToolkit> | null = null;

export function getVerovio(): Promise<VerovioToolkit> {
  loading ??= loadVerovio().catch((err) => {
    loading = null;
    throw err;
  });
  return loading;
}

async function loadVerovio(): Promise<VerovioToolkit> {
  const tk = await createToolkit();
  tk.setOptions({
    footer: "none",
    svgViewBox: true,
    // Render every movement — without this only the first <mdiv> paginates.
    mdivAll: true,
    // Write each measure's number as data-n, so a fail's measure range can
    // be highlighted in the rendered encoding.
    svgAdditionalAttribute: ["measure@n"],
  });
  toolkit = tk;
  return tk;
}

/** The loaded toolkit, or null before the first `getVerovio()` has resolved. */
export function loadedVerovio(): VerovioToolkit | null {
  return toolkit;
}

/**
 * One page as sanitised SVG. The MEI behind a render is volunteer-supplied, so
 * this is what makes the markup safe to inject.
 */
export function renderPage(tk: VerovioToolkit, page: number): string {
  // DOMPurify serialises through HTML, which writes U+00A0 as &nbsp; — an
  // entity XML does not define. Rewritten numeric so the SVG also parses as
  // XML (multimeasure-rest markers carry it).
  return DOMPurify.sanitize(
    withinPage(tk, page, tk.renderToSVG(page)),
    SANITIZE_SVG,
  ).replaceAll("&nbsp;", "&#160;");
}
