import { test } from "node:test";
import assert from "node:assert/strict";
import {
  blockedNote,
  campaignPieces,
  coverPages,
  createPiece,
  followPages,
  fillMetadata,
  initialPieces,
  nextPieceId,
  overlappingPiece,
  pagesCovered,
  pagesToDetect,
  pieceColour,
  pieceForBox,
  pieceHeader,
  pieceName,
  pieceTitle,
  partitionPages,
  startFromEncoding,
  suggestEncoding,
  zonesOverlap,
  PIECE_COLOURS,
  type Piece,
} from "../pieces.ts";
import { formatRanges } from "../util.ts";

const box = (ulx: number, uly: number, lrx: number, lry: number) => ({
  ulx,
  uly,
  lrx,
  lry,
});

function facsimilePiece(id: string, zones: Piece["zones"]): Piece {
  return { ...createPiece([]), id, zones };
}

test("numbers piece ids in sequence, skipping ones already taken", () => {
  assert.equal(nextPieceId([]), "piece-01");
  const one = createPiece([]);
  assert.equal(one.id, "piece-01");
  assert.equal(nextPieceId([one]), "piece-02");
  // A gap left by a removed piece must not produce a duplicate id.
  const kept = { ...one, id: "piece-02" };
  assert.equal(nextPieceId([kept]), "piece-03");
});

test("cycles colours once there are more pieces than hues", () => {
  assert.equal(pieceColour(0), "var(--zone-1)");
  assert.equal(pieceColour(PIECE_COLOURS - 1), `var(--zone-${PIECE_COLOURS})`);
  assert.equal(pieceColour(PIECE_COLOURS), "var(--zone-1)");
});

test("copies only the fields a piece can own, without sharing the contributor objects", () => {
  const original = createPiece([]).meta;
  original.title = "First piece";
  original.composer = "L. van Beethoven";
  original.lyricist = "J. W. von Goethe";
  original.instrumentation = "voice, piano";
  original.compositionDate = "1815";
  original.scoreType = "Vocal score";
  original.note = "Shared note.";
  original.publisher = "Breitkopf & Härtel";
  original.date = "1802";
  original.shelfmark = "Mus.Hs.16481";
  original.contributors = [{ name: "A. Editor", role: "editor" }];
  const copy = fillMetadata(createPiece([]).meta, original);
  assert.equal(copy.composer, "L. van Beethoven");
  assert.equal(copy.lyricist, "J. W. von Goethe");
  assert.equal(copy.instrumentation, "voice, piano");
  assert.equal(copy.compositionDate, "1815");
  assert.equal(copy.scoreType, "");
  assert.equal(copy.note, "Shared note.");
  assert.equal(copy.title, "");
  assert.equal(copy.publisher, "");
  assert.equal(copy.date, "");
  assert.equal(copy.shelfmark, "");
  copy.title = "Second piece";
  copy.contributors[0].name = "B. Editor";
  assert.equal(original.title, "First piece");
  assert.equal(original.contributors[0].name, "A. Editor");
});

test("fills only the empty fields of a piece", () => {
  const from = createPiece([]).meta;
  from.composer = "L. van Beethoven";
  from.editor = "C. Czerny";
  from.note = "Shared note.";
  from.contributors = [{ name: "A. Engraver", role: "engraver" }];
  const own = createPiece([]).meta;
  own.title = "Second piece";
  own.composer = "F. Schubert";
  own.editor = " ";
  own.contributors = [{ name: "B. Arranger", role: "arranger" }];
  own.extraHeadXml = "<extMeta/>";
  const filled = fillMetadata(own, from);
  assert.equal(filled.title, "Second piece");
  assert.equal(filled.composer, "F. Schubert");
  assert.equal(filled.editor, "C. Czerny");
  assert.equal(filled.note, "Shared note.");
  assert.deepEqual(filled.contributors, own.contributors);
  assert.equal(filled.extraHeadXml, "<extMeta/>");
  own.contributors = [{ name: "", role: "" }];
  assert.deepEqual(fillMetadata(own, from).contributors, from.contributors);
});

test("the only piece of a campaign takes the source's title unless it has its own", () => {
  const source = { title: " Six Songs " };
  const zone = { surface: 0, ...box(0, 0, 10, 10) };
  const first = facsimilePiece("piece-01", [zone]);
  const second = facsimilePiece("piece-02", []);
  assert.equal(pieceTitle([first], first, source), "Six Songs");
  assert.equal(pieceTitle([first, second], first, source), "");
  assert.equal(pieceName([first, second], first, source), "Piece 1");
  const left = { ...second, noRegions: true };
  assert.equal(pieceTitle([first, left], first, source), "Six Songs");
  assert.equal(pieceTitle([first, left], left, source), "");
  first.meta.title = "May";
  assert.equal(pieceTitle([first], first, source), "May");
});

test("a piece is created with the source's composer unless it has its own", () => {
  const source = { title: "Six Songs", composer: "G. Meyerbeer " };
  const zone = { surface: 0, ...box(0, 0, 10, 10) };
  const first = facsimilePiece("piece-01", [zone]);
  const second = facsimilePiece("piece-02", [{ ...zone, surface: 1 }]);
  second.meta.composer = "F. Schubert";
  const pieces = [first, second];
  assert.deepEqual(pieceHeader(pieces, first, source), {
    title: "",
    composer: "G. Meyerbeer",
  });
  assert.equal(pieceHeader(pieces, second, source).composer, "F. Schubert");
});

test("covering pages leaves those with regions of another piece alone", () => {
  const sizes = [
    { width: 10, height: 20 },
    { width: 10, height: 20 },
  ];
  const first = facsimilePiece("piece-01", [
    { surface: 0, ...box(0, 0, 10, 10) },
  ]);
  const second = facsimilePiece("piece-02", []);
  const pieces = [first, second];
  const result = coverPages(pieces, 1, [0, 1], sizes);
  assert.equal(first.zones.length, 1);
  assert.deepEqual(second.zones, [{ surface: 1, ...box(0, 0, 10, 20) }]);
  assert.equal(
    blockedNote(result, (p) => p.id, "Two"),
    "Page 1 has regions of piece-01. Remove them first to give the page to Two.",
  );
  assert.equal(
    blockedNote(coverPages(pieces, 1, [1], sizes), (p) => p.id, "Two"),
    null,
  );
});

test("lists the pages a piece covers, deduplicated and in order", () => {
  const piece = facsimilePiece("piece-01", [
    { surface: 2, ...box(0, 0, 10, 10) },
    { surface: 0, ...box(0, 0, 10, 10) },
    { surface: 2, ...box(20, 20, 30, 30) },
  ]);
  assert.deepEqual(pagesCovered(piece), [0, 2]);
});

test("sends only the pages inside a detected piece's region to the detector", () => {
  // Page 0 is a title page in no region, page 4 a page left between pieces.
  const song = facsimilePiece("piece-01", [
    { surface: 2, ...box(0, 0, 10, 10) },
    { surface: 1, ...box(0, 0, 10, 10) },
  ]);
  const omr = facsimilePiece("piece-02", [
    { surface: 3, ...box(0, 0, 10, 10) },
  ]);
  const later = facsimilePiece("piece-03", [
    { surface: 5, ...box(0, 0, 10, 10) },
    { surface: 2, ...box(20, 20, 30, 30) },
  ]);
  const pieces = [song, omr, later];
  assert.deepEqual(
    pagesToDetect(pieces, (p) => p.id !== "piece-02"),
    [1, 2, 5],
    "ascending, a shared page once, the OMR piece's page and the pages in no region left out",
  );
  assert.deepEqual(
    pagesToDetect(pieces, () => false),
    [],
  );
});

test("writes page numbers as ranges", () => {
  assert.equal(formatRanges([]), "");
  assert.equal(formatRanges([4]), "4");
  assert.equal(formatRanges([1, 2, 3]), "1–3");
  assert.equal(formatRanges([1, 2, 4]), "1–2, 4");
  assert.equal(formatRanges([1, 3, 5]), "1, 3, 5");
  assert.equal(
    formatRanges(Array.from({ length: 34 }, (_, i) => i + 1)),
    "1–34",
    "one unbroken run stays one range",
  );
});

test("two regions overlap only where they share area on the same page", () => {
  const a = { surface: 0, ...box(0, 0, 100, 100) };
  assert.equal(zonesOverlap(a, { surface: 0, ...box(50, 50, 150, 150) }), true);
  assert.equal(
    zonesOverlap(a, { surface: 1, ...box(50, 50, 150, 150) }),
    false,
    "another page",
  );
  assert.equal(
    zonesOverlap(a, { surface: 0, ...box(100, 0, 200, 100) }),
    false,
    "edge to edge",
  );
});

test("finds the other piece a region overlaps", () => {
  const pieces = [
    facsimilePiece("piece-01", [{ surface: 0, ...box(0, 0, 100, 200) }]),
    facsimilePiece("piece-02", [{ surface: 0, ...box(100, 0, 200, 200) }]),
  ];
  // Its own regions never count as a clash.
  assert.equal(
    overlappingPiece(pieces, 0, { surface: 0, ...box(0, 0, 100, 200) }),
    -1,
  );
  assert.equal(
    overlappingPiece(pieces, 0, { surface: 0, ...box(90, 0, 150, 200) }),
    1,
  );
  assert.equal(
    overlappingPiece(pieces, 0, { surface: 1, ...box(0, 0, 200, 200) }),
    -1,
  );
});

test("assigns a measure box to the piece whose region contains its centre", () => {
  const pieces = [
    facsimilePiece("piece-01", [{ surface: 0, ...box(0, 0, 100, 100) }]),
    facsimilePiece("piece-02", [{ surface: 0, ...box(100, 0, 200, 100) }]),
  ];
  const cases: Array<[string, number, ReturnType<typeof box>, number]> = [
    ["inside piece-01", 0, box(10, 10, 40, 40), 0],
    ["inside piece-02", 0, box(150, 10, 180, 40), 1],
    // Edges may spill past the region; the centre decides.
    ["centre outside every region", 0, box(90, 90, 130, 130), -1],
    ["centre inside, edges spilling", 0, box(80, 80, 110, 110), 0],
    ["page no region covers", 1, box(10, 10, 40, 40), -1],
  ];
  for (const [label, surface, b, expected] of cases) {
    assert.equal(pieceForBox(pieces, surface, b), expected, label);
  }
});

test("partitions detected boxes between the pieces that contain them", () => {
  // Two pieces split page 0 left/right; piece-01 also covers page 1.
  const pieces = [
    facsimilePiece("piece-01", [
      { surface: 0, ...box(0, 0, 100, 200) },
      { surface: 1, ...box(0, 0, 200, 200) },
    ]),
    facsimilePiece("piece-02", [{ surface: 0, ...box(100, 0, 200, 200) }]),
  ];
  const detected = [
    {
      image: "img/01.jpg",
      width: 200,
      height: 200,
      boxes: [
        box(10, 10, 40, 40),
        box(150, 10, 180, 40),
        box(400, 400, 450, 450),
      ],
    },
    {
      image: "img/02.jpg",
      width: 200,
      height: 200,
      boxes: [box(20, 20, 60, 60)],
    },
  ];
  const split = partitionPages(pieces, detected);

  assert.deepEqual(
    split[0].map((p) => [p.image, p.measures.length]),
    [
      ["img/01.jpg", 1],
      ["img/02.jpg", 1],
    ],
  );
  assert.deepEqual(
    split[1].map((p) => [p.image, p.measures.length]),
    [["img/01.jpg", 1]],
  );
  // The box at (400,400) sits in no region and is dropped by both.
  const kept = split.reduce(
    (n, s) => n + s.reduce((m, p) => m + p.measures.length, 0),
    0,
  );
  assert.equal(kept, 3);
});

test("a piece keeps a page it covers without measures", () => {
  // The piece covers the source's pages 2 and 3 only.
  const pieces = [
    facsimilePiece("piece-01", [
      { surface: 1, ...box(0, 0, 200, 200) },
      { surface: 2, ...box(0, 0, 200, 200) },
    ]),
  ];
  const blank = { image: "img/01.jpg", width: 200, height: 200, boxes: [] };
  const detected = [
    blank,
    { image: "img/02.jpg", width: 200, height: 200, boxes: [] },
    {
      image: "img/03.jpg",
      width: 200,
      height: 200,
      boxes: [box(10, 10, 40, 40)],
    },
  ];
  const [split] = partitionPages(pieces, detected);
  assert.deepEqual(
    split.map((p) => [p.image, p.measures.length]),
    [
      ["img/02.jpg", 0],
      ["img/03.jpg", 1],
    ],
  );
});

test("starts with one piece, linked to the upload when there is exactly one", () => {
  for (const names of [[], ["prelude.musicxml", "fugue.mei"]]) {
    const pieces = initialPieces(names);
    assert.equal(pieces.length, 1);
    assert.equal(pieces[0].id, "piece-01");
    assert.deepEqual(pieces[0].zones, []);
    assert.equal(pieces[0].encodingName, undefined);
  }
  assert.equal(initialPieces(["sonata.mei"])[0].encodingName, "sonata.mei");
});

test("startFromEncoding sets and clears the encoding a piece starts from", () => {
  const pieces = initialPieces(["prelude.mei", "fugue.mei"]);
  startFromEncoding(pieces, 0, "fugue.mei");
  assert.equal(pieces[0].encodingName, "fugue.mei");
  startFromEncoding(pieces, 0, undefined);
  assert.equal(pieces[0].encodingName, undefined);
  // An index without a piece changes nothing.
  startFromEncoding(pieces, 3, "fugue.mei");
  assert.equal(pieces.length, 1);
});

test("followPages moves regions with their pages and drops those on pages left out", () => {
  const zone = (surface: number) => ({ surface, ...box(0, 0, 10, 10) });
  const pieces = [facsimilePiece("P1", [zone(0), zone(1), zone(2)])];
  const [moved] = followPages(
    pieces,
    ["page-1", "page-2", "page-3"],
    ["page-3", "page-1"],
  );
  assert.deepEqual(
    moved.zones.map((z) => z.surface),
    [1, 0],
  );
});

test("campaignPieces leaves out a piece that covers no regions on purpose", () => {
  const zone = { surface: 0, ...box(0, 0, 10, 10) };
  const none = { ...facsimilePiece("piece-01", []), noRegions: true };
  const marked = facsimilePiece("piece-02", [zone]);
  // A region marked after the switch was set counts.
  const both = { ...facsimilePiece("piece-03", [zone]), noRegions: true };
  assert.deepEqual(
    campaignPieces([none, marked, both]).map((p) => p.id),
    ["piece-02", "piece-03"],
  );
  assert.deepEqual(campaignPieces([none]), []);
});

test("suggestEncoding pairs by title, else by order of the file names", () => {
  const piece = (title: string, encodingName?: string): Piece => {
    const p = createPiece([]);
    p.meta.title = title;
    p.encodingName = encodingName;
    return p;
  };
  const names = ["10_fugue.mei", "2_prelude.mei", "1_intro.mei"];
  // A word of the title in one file name decides.
  assert.equal(
    suggestEncoding([piece("Fugue in C")], 0, names),
    "10_fugue.mei",
  );
  // Without a title: unused files in numeric order, pieces in order.
  const untitled = [piece(""), piece(""), piece("")];
  assert.equal(suggestEncoding(untitled, 0, names), "1_intro.mei");
  assert.equal(suggestEncoding(untitled, 1, names), "2_prelude.mei");
  assert.equal(suggestEncoding(untitled, 2, names), "10_fugue.mei");
  // A file a piece starts from is not suggested again, and a piece that has
  // one gets no suggestion.
  const mixed = [piece("", "1_intro.mei"), piece("")];
  assert.equal(suggestEncoding(mixed, 0, names), undefined);
  assert.equal(suggestEncoding(mixed, 1, names), "2_prelude.mei");
  // Two files share the title's word: the order decides.
  assert.equal(
    suggestEncoding([piece("Sonata")], 0, ["sonata_b.mei", "sonata_a.mei"]),
    "sonata_a.mei",
  );
  assert.equal(suggestEncoding([piece("x")], 0, []), undefined);
});
