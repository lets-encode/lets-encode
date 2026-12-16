import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSourceHead,
  emptySourceMetadata,
  parseSourceHead,
} from "../source-metadata.ts";
import { filledSource as filled } from "./source-fixture.ts";

test("round-trips every field it models", () => {
  const meta = filled();
  assert.deepEqual(parseSourceHead(buildSourceHead(meta)), meta);
});

test("escapes markup-significant characters in values", () => {
  const meta = { ...emptySourceMetadata(), title: 'Sonata <b> & "Co"' };
  const xml = buildSourceHead(meta);
  assert.match(
    xml,
    /<title[^>]*>Sonata &lt;b&gt; &amp; &quot;Co&quot;<\/title>/,
  );
  assert.equal(parseSourceHead(xml).title, 'Sonata <b> & "Co"');
});

test("leaves unknown fields out rather than emitting empty elements", () => {
  const xml = buildSourceHead({ ...emptySourceMetadata(), title: "Untitled" });
  assert.ok(!xml.includes("<publisher"));
  assert.ok(!xml.includes("<sourceDesc"));
  assert.ok(!xml.includes("<respStmt"));
  // pubStmt is required by MEI, so it stays even when empty.
  assert.match(xml, /<pubStmt\b/);
});

test("keeps the composer and editor distinct from other contributors", () => {
  const xml = buildSourceHead(filled());
  assert.match(
    xml,
    /<persName[^>]*role="composer"[^>]*>L\. van Beethoven<\/persName>/,
  );
  assert.match(xml, /<persName[^>]*role="editor"[^>]*>A\. Editor<\/persName>/);
  assert.match(
    xml,
    /<persName[^>]*role="lyricist"[^>]*>J\. W\. von Goethe<\/persName>/,
  );
  const parsed = parseSourceHead(xml);
  assert.equal(parsed.composer, "L. van Beethoven");
  assert.equal(parsed.editor, "A. Editor");
  assert.equal(parsed.lyricist, "J. W. von Goethe");
  assert.deepEqual(
    parsed.contributors.map((c) => c.role),
    ["engraver"],
  );
});

test("the edition's year is a date within the edition", () => {
  const xml = buildSourceHead(filled());
  assert.match(
    xml,
    /<edition[^>]*>2nd revised edition <date[^>]*>1854<\/date><\/edition>/,
  );
  const parsed = parseSourceHead(xml);
  assert.equal(parsed.edition, "2nd revised edition");
  assert.equal(parsed.editionDate, "1854");

  // A year with no edition text still has a home.
  const dateOnly = buildSourceHead({
    ...emptySourceMetadata(),
    editionDate: "1854",
  });
  assert.match(dateOnly, /<edition[^>]*><date[^>]*>1854<\/date><\/edition>/);
  assert.equal(parseSourceHead(dateOnly).editionDate, "1854");
});

test("the work's instrumentation and year go in the work list, the type of score in the manifestation", () => {
  const xml = buildSourceHead({
    ...filled(),
    instrumentation: "voice, , piano ",
  });
  const work = /<workList\b[\s\S]*<\/workList>/.exec(xml)?.[0] ?? "";
  assert.match(work, /<work[^>]*>\s*<title[^>]*>Sonate für Klavier<\/title>/);
  assert.match(
    work,
    /<creation[^>]*>\s*<date[^>]*>1798<\/date>\s*<\/creation>/,
  );
  assert.deepEqual(
    [...work.matchAll(/<perfRes\b[^>]*>([^<]*)<\/perfRes>/g)].map((m) => m[1]),
    ["voice", "piano"],
  );
  const manifestation =
    /<manifestation\b[\s\S]*<\/manifestation>/.exec(xml)?.[0] ?? "";
  assert.match(
    manifestation,
    /<classification[^>]*>\s*<termList[^>]*>\s*<term[^>]*>Playing score<\/term>/,
  );
  // The work list sits before the manifestation list, as MEI orders them.
  assert.ok(xml.indexOf("<workList") < xml.indexOf("<manifestationList"));

  const parsed = parseSourceHead(xml);
  assert.equal(parsed.instrumentation, "voice, piano");
  assert.equal(parsed.compositionDate, "1798");
  assert.equal(parsed.scoreType, "Playing score");
  assert.equal(parsed.extraHeadXml, "");

  // Nothing known about the work means no work list.
  assert.ok(
    !buildSourceHead({ ...emptySourceMetadata(), title: "T" }).includes(
      "<workList",
    ),
  );
});

test("drops contributors with no name", () => {
  const meta = {
    ...emptySourceMetadata(),
    contributors: [
      { name: "  ", role: "engraver" },
      { name: "Real Person", role: "engraver" },
    ],
  };
  assert.deepEqual(parseSourceHead(buildSourceHead(meta)).contributors, [
    { name: "Real Person", role: "engraver" },
  ]);
});

test("preserves head markup the form does not model, across a round trip", () => {
  const hand = `<meiHead>
   <fileDesc>
      <titleStmt><title>Hand written</title></titleStmt>
      <pubStmt></pubStmt>
   </fileDesc>
   <encodingDesc>
      <projectDesc><p>Encoded for a study.</p></projectDesc>
   </encodingDesc>
</meiHead>`;
  const parsed = parseSourceHead(hand);
  assert.equal(parsed.title, "Hand written");
  assert.ok(parsed.extraHeadXml.includes("<encodingDesc>"));

  // The preserved block survives a rebuild — gaining xml:ids like every other
  // element — and a further parse/rebuild cycle is stable.
  const rebuilt = buildSourceHead(parsed);
  assert.match(
    rebuilt,
    /<projectDesc[^>]*><p[^>]*>Encoded for a study\.<\/p><\/projectDesc>/,
  );
  assert.equal(parseSourceHead(rebuilt).title, parsed.title);
  assert.equal(buildSourceHead(parseSourceHead(rebuilt)), rebuilt);
});

test("returns empty metadata for text with no header", () => {
  assert.deepEqual(
    parseSourceHead("<mei><music/></mei>"),
    emptySourceMetadata(),
  );
});

test("describes the source in the manifestation, not the file", () => {
  const xml = buildSourceHead(filled());
  const manifestation =
    /<manifestation\b[\s\S]*<\/manifestation>/.exec(xml)?.[0] ?? "";
  assert.match(
    manifestation,
    /<pubStmt[^>]*>[\s\S]*<publisher[^>]*>Breitkopf &amp; Härtel<\/publisher>/,
  );
  assert.match(manifestation, /<editionStmt[^>]*>\s*<edition\b/);
  assert.match(
    manifestation,
    /<physLoc[^>]*>\s*<repository[^>]*>Austrian National Library<\/repository>\s*<identifier[^>]*>Mus\.Hs\.16481<\/identifier>/,
  );
  // The file's own pubStmt stays, but says nothing about the source.
  const fileDesc = /<fileDesc\b[\s\S]*<\/fileDesc>/.exec(xml)?.[0] ?? "";
  assert.ok(!fileDesc.includes("<publisher"));
});

test("a shelfmark without a repository becomes the manifestation identifier", () => {
  const meta = { ...emptySourceMetadata(), shelfmark: "Mus.Hs.16481" };
  const xml = buildSourceHead(meta);
  assert.ok(!xml.includes("<physLoc"));
  assert.match(
    xml,
    /<manifestation[^>]*>\s*<identifier[^>]*>Mus\.Hs\.16481<\/identifier>/,
  );
  assert.equal(parseSourceHead(xml).shelfmark, "Mus.Hs.16481");
});

test("trims surrounding whitespace from typed values", () => {
  const xml = buildSourceHead({
    ...emptySourceMetadata(),
    title: "  Padded  ",
  });
  assert.match(xml, /<title[^>]*>Padded<\/title>/);
});

test("reads a header in linear time whatever its comments hold", () => {
  const head = buildSourceHead(filled());
  // Start tags with no ">" after them, in comments that end the element
  // around them early, and person names and dates never closed.
  const crafted = head
    .replace("</title>", `<!--${"<b ".repeat(64 * 1024)}</title>--></title>`)
    .replace(
      "</respStmt>",
      `<!--${"<persName>".repeat(32 * 1024)}--></respStmt>`,
    )
    .replace("</edition>", `<!--${"<date ".repeat(64 * 1024)}--></edition>`);
  assert.ok(crafted.length > head.length + 900_000);
  const started = performance.now();
  parseSourceHead(crafted);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1000, `took ${Math.round(elapsed)} ms`);
});
