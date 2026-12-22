// Browser-side MEI schema check: the same validator and schema the campaign
// automation applies to a submission, run before a pull request is opened so
// a score that would fail the machine-check is refused at once. The
// automation's check stays authoritative. The library (1 MB) and the schema
// (1.3 MB) load on first use only.

import type {
  ErrorDetail,
  RelaxNGValidator,
} from "../../scripts/vendor/libxml2-wasm/index.mjs";
import { readMeasures } from "./encoding-align.ts";
import { mergeEncoding } from "./encoding-merge.ts";
import { buildFacsimileMei, parseScoreDef } from "./mei-facsimile.ts";
import { addXmlIds } from "./mei-ids.ts";
import {
  DOCTYPE_REJECTION,
  checkMeiAgainst,
  hasDoctype,
  meiValidatorLoader,
} from "./mei-schema.ts";
import { buildPieceHead, emptySourceMetadata } from "./source-metadata.ts";
import { escapeRegex, startTags, tagAttribute, tagsIn } from "./mei-xml.ts";

const importLib = () => import("../../scripts/vendor/libxml2-wasm/index.mjs");
const loadMeiValidator = meiValidatorLoader(importLib);

/**
 * Why `content` fails the MEI schema check, or null when it passes — or when
 * the check cannot run (library or schema unavailable), in which case the
 * submission proceeds and the automation's check decides.
 */
export async function checkMei(content: string): Promise<string | null> {
  if (hasDoctype(content)) return DOCTYPE_REJECTION.error;
  try {
    const check = checkMeiAgainst(await loadMeiValidator(), content);
    return check.ok ? null : check.error;
  } catch (e) {
    console.warn(
      "[mei-check] unavailable, leaving the check to the automation:",
      (e as Error).message,
    );
    return null;
  }
}

/** What libxml2 reports on the text, parsed and with a validator checked. */
async function errorsOf(
  text: string,
  validator?: RelaxNGValidator,
): Promise<ErrorDetail[]> {
  const { XmlDocument, ParseOption } = await importLib();
  let doc;
  try {
    doc = XmlDocument.fromString(text, {
      option:
        ParseOption.XML_PARSE_NONET |
        ParseOption.XML_PARSE_BIG_LINES |
        ParseOption.XML_PARSE_IGNORE_ENC,
    });
    validator?.validate(doc);
    return [];
  } catch (e) {
    const { details } = e as { details?: ErrorDetail[] };
    if (!details) throw e;
    // An empty text fails without a detail.
    return details.length ? details : [{ message: "empty", line: 1, col: 0 }];
  } finally {
    doc?.dispose();
  }
}

/**
 * Why an uploaded MEI or MusicXML text is not well-formed XML, as a sentence
 * that names the measure where it is known; null when it is well-formed. A
 * repeated xml:id, an undeclared namespace prefix and an undefined entity do
 * not count, although libxml2 reports them here too.
 */
export async function checkWellFormed(text: string): Promise<string | null> {
  const error = (await errorsOf(text)).find(
    (d) =>
      !/^(ID \S+ already defined|Namespace |Entity '[^']*' not defined)/.test(
        d.message,
      ),
  );
  if (!error) return null;
  if (!text.trim()) return "The file is empty.";
  const at = lineStart(text, error.line) + error.col;
  const start = text.lastIndexOf("<measure ", at);
  const inside = start >= 0 && !text.slice(start, at).includes("</measure>");
  const tag = inside ? text.slice(start) : "";
  const n = tagAttribute(tag, "n") ?? tagAttribute(tag, "number");
  const where = n ? ` in measure ${n}` : "";
  const root = [...tagsIn(text)].find((t) => t.kind === "start")?.name;
  return root && !new RegExp(`</${escapeRegex(root)}\\s*>`).test(text)
    ? `The file is cut off${where}: its end is missing.`
    : `The file is not well-formed XML${where}, line ${error.line}: ${error.message.trim()}.`;
}

/**
 * Why an uploaded encoding, as MEI, cannot be used, as a sentence that names
 * the measure where it is known; null when it can. The file has to be
 * well-formed XML (checkWellFormed), and valid against the MEI schema as it is
 * or in the form the encoding alignment gives its measures in the score
 * (asAligned), where its own header and layout do not count. An MEI file
 * without measures passes. A file that declares an MEI version before 5 is
 * checked for well-formedness only, as the schema is that of MEI 5.1. A schema
 * that cannot be loaded leaves the check to the alignment's submission.
 */
export async function checkEncoding(mei: string): Promise<string | null> {
  const broken = await checkWellFormed(mei);
  if (broken) return broken;

  const root = [...startTags(mei, "mei")][0]?.tag ?? "";
  if (parseInt(tagAttribute(root, "meiversion") ?? "", 10) < 5) return null;

  let validator;
  try {
    ({ validator } = await loadMeiValidator());
  } catch (e) {
    console.warn(
      "[mei-check] unavailable, encoding not checked against the schema:",
      (e as Error).message,
    );
    return null;
  }
  if (!(await errorsOf(mei, validator)).length) return null;
  const aligned = asAligned(mei);
  if (aligned === null) return root ? null : "The file is not MEI.";
  // One tag per line, so that an error's line names its element.
  const text = aligned.replace(/></g, ">\n<");
  const [error] = await errorsOf(text, validator);
  return error ? invalid(text, error) : null;
}

/**
 * The file's measures in a score of as many measures, merged as the encoding
 * alignment merges them; null for a file without measures.
 */
function asAligned(mei: string): string | null {
  const upload = addXmlIds(mei, "u-");
  const file = readMeasures(upload);
  if (!file.length) return null;
  const staves = parseScoreDef(upload).staves.map((_, s) => s + 1);
  const box = { ulx: 0, uly: 0, lrx: 1, lry: 1 };
  const skeleton = buildFacsimileMei(
    {
      headXml: buildPieceHead(
        { title: "", composer: "" },
        emptySourceMetadata(),
      ),
      pages: [
        {
          image: "img",
          width: 1,
          height: 1,
          zones: file.map((measure, i) => ({
            box,
            label: measure.label || String(i + 1),
            pb: i === 0,
            sb: false,
          })),
        },
      ],
    },
    { withBreaks: true, emptyMeasures: true },
  );
  return mergeEncoding(
    skeleton,
    upload,
    {
      matches: file.map((_, measure) => ({ measure, part: 0 })),
      unplaced: [],
      ambiguous: [],
      conflicts: [],
    },
    staves,
    staves.length,
    { structureLater: true },
  ).mei;
}

/** Where the text's line `line` (1-based) begins. */
function lineStart(text: string, line: number): number {
  let at = 0;
  for (let n = 1; n < line; n++) at = text.indexOf("\n", at) + 1;
  return at;
}

function invalid(text: string, error: ErrorDetail): string {
  const at = lineStart(text, error.line);
  const measure = readMeasures(text).find((m) => m.start <= at && at < m.end);
  const where = measure ? `Measure ${measure.label}: ` : "";
  return `${where}${reasonOf(error.message.trim(), text.slice(at))}.`;
}

/** The validator's message in words; `from` is the text from its line on. */
function reasonOf(message: string, from: string): string {
  const [, attribute, element] =
    /^Invalid attribute (\S+) for element (\S+)$/.exec(message) ?? [];
  if (attribute) {
    // The line of an error far down a long file can be the one after.
    const value = new RegExp(`^\\s*<${element}\\b`).test(from)
      ? tagAttribute(from, attribute)
      : null;
    return value === null
      ? `the attribute ${attribute} of <${element}> is not allowed`
      : `${attribute}="${value}" on <${element}> is not allowed`;
  }
  const misplaced = /^Did not expect element (\S+) there$/.exec(message)?.[1];
  if (misplaced)
    return `${misplaced === "text" ? "text" : `<${misplaced}>`} is not allowed at this place`;
  const id = /^ID (\S+) already defined$/.exec(message)?.[1];
  if (id) return `the xml:id "${id}" is used more than once`;
  return message;
}
