import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import {
  addToUpload,
  blobToBase64,
  classifyUpload,
  exifOrientation,
  iiifCanvasUrl,
  iiifProxyUrl,
  parseIiifManifest,
  prepareCandidates,
  fetchCanvasPreview,
  EncodingsRefused,
  resolvePages,
  fetchIiifCanvases,
  IIIF_PREVIEW_REQUESTS,
  IIIF_REQUESTS_PER_SECOND,
  PREVIEW_IMAGE_EDGE,
  type IiifCanvas,
  type PageCandidate,
  type PdfRenderOptions,
} from "../prepare-images.ts";
import { measure, upload } from "./encoding-fixture.ts";

/** A stand-in for an uploaded File: only name/type and the bytes are read. */
function fakeFile(
  name: string,
  type = "",
  text = "",
  bytes: Uint8Array = new Uint8Array(),
): File {
  return {
    name,
    type,
    text: async () => text,
    arrayBuffer: async () => bytes.buffer,
  } as unknown as File;
}

/** A TIFF block whose IFD0 holds one Orientation entry, in either byte order. */
function tiff(orientation: number, little: boolean): number[] {
  const u16 = (n: number) => (little ? [n & 0xff, n >> 8] : [n >> 8, n & 0xff]);
  const u32 = (n: number) => (little ? [n, 0, 0, 0] : [0, 0, 0, n]);
  return [
    ...(little ? [0x49, 0x49] : [0x4d, 0x4d]),
    ...u16(42),
    ...u32(8),
    ...u16(2),
    // An unrelated entry (ImageWidth) before the Orientation one.
    ...u16(0x0100),
    ...u16(3),
    ...u32(1),
    ...u16(640),
    0,
    0,
    ...u16(0x0112),
    ...u16(3),
    ...u32(1),
    ...u16(orientation),
    0,
    0,
  ];
}

/** A JPEG header: SOI, an APP0 segment, then APP1 Exif carrying `tiffBytes`. */
function jpeg(tiffBytes: number[]): Uint8Array {
  const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiffBytes];
  const app0 = [0xff, 0xe0, 0, 4, 0x4a, 0x46];
  const app1 = [0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 0xff];
  return new Uint8Array([0xff, 0xd8, ...app0, ...app1, ...exif, 0xff, 0xda]);
}

/** A PNG signature followed by an eXIf chunk carrying `tiffBytes` (CRC zeroed). */
function png(tiffBytes: number[]): Uint8Array {
  const n = tiffBytes.length;
  return new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...[0, 0, n >> 8, n & 0xff],
    0x65,
    0x58,
    0x49,
    0x66,
    ...tiffBytes,
    0,
    0,
    0,
    0,
  ]);
}

const blob = (marker: string) => ({ marker }) as unknown as Blob;

const service = (id: string): IiifCanvas => ({
  service: id,
  url: `${id}/canvas.jpg`,
});

// Injected browser steps: no canvas, pdf.js or verovio outside a browser. `wait`
// returns at once, so tests that are not about pacing do not pay for it.
const stubs = {
  renderPdf: async (file: File, options: PdfRenderOptions) =>
    (options.pages ?? [1, 2]).map((page) =>
      blob(`${file.name}-p${page}@${options.scale}`),
    ),
  downscale: async (b: Blob) => b,
  toMei: async (f: File) => `<mei><!-- ${f.name} --></mei>`,
  checkEncoding: async () => null,
  wait: async () => {},
};

/** The nth canvas a relay URL points at, from `.../img/<n>/...` escaped in it. */
const canvasNumber = (input: RequestInfo | URL) =>
  Number(String(input).match(/img%2F(\d+)/)?.[1] ?? 0);

/** A failed answer with the broker's markers: whose answer the status is, and
    which limit it names. */
const failed = (status: number, upstream?: string, limit?: string) =>
  Response.json(null, {
    status,
    headers: {
      ...(upstream && { "x-lets-encode-upstream": upstream }),
      ...(limit && { "x-lets-encode-limit": limit }),
    },
  });
/** A status the relay passed through from the source server. */
const relayed = (status: number) => failed(status, "iiif");
/** The relay's rate-limit refusal, which it marks as its own answer. */
const refused = (status: number) => failed(status, "broker");
/** The relay's refusal once the account has used the day's allowance. */
const dailyLimited = () => failed(429, "broker", "daily");
/** A delivered image, told apart by `marker`. */
const delivered = (marker: string) =>
  ({ ok: true, blob: async () => blob(marker) }) as unknown as Response;

const MANIFEST = "https://iiif.example/manifest";
/** The canvases img/1 to img/`count` of a manifest. */
const canvasList = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    service(`https://iiif.example/img/${i + 1}`),
  );
/** Prepare the previews of `canvases` through the relay. */
const previews = (
  canvases: IiifCanvas[],
  fetchFn: (input: RequestInfo | URL) => Promise<Response>,
  options: { wait?: (ms: number) => Promise<void> } = {},
) =>
  prepareCandidates([], canvases, undefined, {
    ...stubs,
    fetchFn,
    brokerUrl: "/auth",
    ...options,
  });
const markersOf = (candidates: PageCandidate[]) =>
  candidates.map((c) => (c.preview as unknown as { marker: string }).marker);

const okFetch = (marker = "iiif") => {
  const requested: string[] = [];
  const fetchFn = async (input: RequestInfo | URL) => {
    requested.push(String(input));
    return delivered(marker);
  };
  return { requested, fetchFn };
};

test("classifies uploads by MIME type, falling back to the extension", () => {
  const cases: Array<[{ name: string; type?: string }, string | null]> = [
    [{ name: "a.pdf", type: "application/pdf" }, "pdf"],
    [{ name: "scan.PDF" }, "pdf"],
    [{ name: "p1.jpg", type: "image/jpeg" }, "image"],
    [{ name: "p1.PNG" }, "image"],
    [{ name: "score.mei" }, "encoding"],
    [{ name: "score.musicxml" }, "encoding"],
    [{ name: "score.mxl" }, "encoding"],
    [{ name: "notes.txt" }, null],
    // A useful image type wins over a misleading .pdf extension; an unhelpful
    // type still falls back to it.
    [{ name: "scan.pdf", type: "image/jpeg" }, "image"],
    [{ name: "scan.pdf", type: "image/png" }, "image"],
    [{ name: "scan.pdf", type: "application/octet-stream" }, "pdf"],
  ];
  for (const [file, expected] of cases) {
    assert.equal(classifyUpload(file), expected, `${file.name} ${file.type}`);
  }
});

test("asks a canvas for the wanted size, or takes it whole without a service", () => {
  const cases: Array<[string, IiifCanvas, number | null, string]> = [
    [
      "full size",
      service("https://iiif.example/iiif/2/abc"),
      null,
      "https://iiif.example/iiif/2/abc/full/max/0/default.jpg",
    ],
    [
      // A trailing slash on the service id must not double up.
      "capped, trailing slash",
      service("https://iiif.example/iiif/2/abc/"),
      800,
      "https://iiif.example/iiif/2/abc/full/!800,800/0/default.jpg",
    ],
    [
      "capped",
      service("https://iiif.example/img/1"),
      400,
      "https://iiif.example/img/1/full/!400,400/0/default.jpg",
    ],
    [
      "no service",
      { service: null, url: "https://ex/plain.jpg" },
      400,
      "https://ex/plain.jpg",
    ],
  ];
  for (const [label, canvas, maxEdge, expected] of cases) {
    assert.equal(iiifCanvasUrl(canvas, maxEdge), expected, label);
  }
});

/** A Presentation API v3 manifest with one canvas served by `id`. */
const v3Manifest = (id: string) => ({
  items: [{ items: [{ items: [{ body: { service: [{ id }] } }] }] }],
});

const v2Canvas = (resource: object) => ({ images: [{ resource }] });

test("parses canvases from v2 and v3 manifests, and nothing from anything else", () => {
  const cases: Array<[string, unknown, IiifCanvas[]]> = [
    [
      "v2",
      {
        sequences: [
          {
            canvases: [
              v2Canvas({ service: { "@id": "https://iiif.example/img/1" } }),
              v2Canvas({ service: { "@id": "https://iiif.example/img/2" } }),
            ],
          },
        ],
      },
      [
        { service: "https://iiif.example/img/1", url: "" },
        { service: "https://iiif.example/img/2", url: "" },
      ],
    ],
    [
      "v3",
      v3Manifest("https://iiif.example/img/1"),
      [{ service: "https://iiif.example/img/1", url: "" }],
    ],
    [
      // A canvas without an image service falls back to the resource URL.
      "v2 without a service",
      {
        sequences: [
          {
            canvases: [v2Canvas({ "@id": "https://ex/plain.jpg" })],
          },
        ],
      },
      [{ service: null, url: "https://ex/plain.jpg" }],
    ],
    ["null", null, []],
    ["string", "nope", []],
    ["empty object", {}, []],
  ];
  for (const [label, manifest, expected] of cases) {
    assert.deepEqual(parseIiifManifest(manifest), expected, label);
  }
});

test("offers every PDF page, image file and canvas as a candidate, in upload order", async () => {
  const { fetchFn } = okFetch();
  const { candidates } = await prepareCandidates(
    [
      fakeFile("scan.pdf", "application/pdf"),
      fakeFile("extra.png", "image/png"),
    ],
    [service("https://iiif.example/img/1")],
    undefined,
    { ...stubs, fetchFn, brokerUrl: "/auth" },
  );
  assert.deepEqual(
    candidates.map((c) => c.label),
    ["scan.pdf — page 1", "scan.pdf — page 2", "extra.png", "Page 1"],
  );
  assert.deepEqual(
    candidates.map((c) => c.source.kind),
    ["pdf-page", "pdf-page", "file", "iiif"],
  );
  assert.equal(
    new Set(candidates.map((c) => c.id)).size,
    4,
    "ids identify a page",
  );
});

test("reads a source at preview size only, leaving the committing-size work undone", async () => {
  const scales: number[] = [];
  const { requested, fetchFn } = okFetch();
  await prepareCandidates(
    [fakeFile("scan.pdf", "application/pdf")],
    [service("https://iiif.example/img/1")],
    undefined,
    {
      ...stubs,
      renderPdf: async (file, options) => {
        scales.push(options.scale);
        return stubs.renderPdf(file, options);
      },
      downscale: async (b, maxEdge) => {
        assert.equal(maxEdge, PREVIEW_IMAGE_EDGE, "previews are capped small");
        return b;
      },
      fetchFn,
      brokerUrl: "/auth",
    },
  );
  assert.deepEqual(scales, [1.5], "PDF pages are rasterised at preview scale");
  assert.equal(requested.length, 1);
  assert.ok(
    requested[0].includes(
      encodeURIComponent(`!${PREVIEW_IMAGE_EDGE},${PREVIEW_IMAGE_EDGE}`),
    ),
    `expected a preview-size canvas request, got ${requested[0]}`,
  );
  // Canvases are fetched through the relay, never from the host directly.
  assert.ok(
    requested[0].includes("/iiif?url="),
    `expected the relay, got ${requested[0]}`,
  );
  assert.ok(!requested[0].startsWith("https://iiif.example"));
});

test("converts uploaded encodings to MEI and keeps them out of the pages", async () => {
  const { candidates, encodings } = await prepareCandidates(
    [fakeFile("piece.musicxml"), fakeFile("page.jpg", "image/jpeg")],
    [],
    undefined,
    stubs,
  );
  assert.equal(candidates.length, 1);
  assert.deepEqual(encodings, [
    { name: "piece.musicxml", mei: "<mei><!-- piece.musicxml --></mei>" },
  ]);
});

test("two encodings with the same file name keep their own content", async () => {
  const mei = (text: string, lastModified: number) =>
    new File([text], "score.mei", { lastModified });
  const first = mei("<mei>1</mei>", 1);
  let files = addToUpload([], [first, mei("<mei>2</mei>", 2)]);
  files = addToUpload(files, [mei("<mei>3</mei>", 3)]);
  // Each of them dropped again is left out.
  files = addToUpload(files, [first, mei("<mei>2</mei>", 2)]);
  const { encodings } = await prepareCandidates(files, [], undefined, {
    toMei: (file) => file.text(),
    checkEncoding: async () => null,
  });
  assert.deepEqual(
    encodings.map(({ name, mei }) => [name, mei]),
    [
      ["score.mei", "<mei>1</mei>"],
      ["score (2).mei", "<mei>2</mei>"],
      ["score (3).mei", "<mei>3</mei>"],
    ],
  );
});

test("two pages with the same file name keep it", () => {
  const page = (lastModified: number) =>
    new File(["a"], "1.jpg", { lastModified });
  assert.deepEqual(
    addToUpload([], [page(1), page(2), page(1)]).map((f) => f.name),
    ["1.jpg", "1.jpg"],
  );
});

test("refuses unusable encodings together, before any page is read", async () => {
  const steps: string[] = [];
  await assert.rejects(
    () =>
      prepareCandidates(
        [
          fakeFile("page.jpg", "image/jpeg"),
          fakeFile("a.mei"),
          fakeFile("b.mei"),
          fakeFile("c.mei"),
        ],
        [],
        ({ step }) => step && steps.push(step),
        {
          ...stubs,
          checkEncoding: async (mei) =>
            mei.includes("b.mei") ? null : "Measure 2: not allowed.",
        },
      ),
    (err) => {
      assert.ok(err instanceof EncodingsRefused);
      assert.deepEqual(err.files, [
        { name: "a.mei", reason: "Measure 2: not allowed." },
        { name: "c.mei", reason: "Measure 2: not allowed." },
      ]);
      return true;
    },
  );
  assert.deepEqual(steps, [
    "Checking a.mei (1 of 4)",
    "Checking b.mei (2 of 4)",
    "Checking c.mei (3 of 4)",
  ]);
});

test("refuses a MusicXML file that is cut off, before it is converted", async () => {
  await assert.rejects(
    () =>
      prepareCandidates(
        [
          fakeFile(
            "cut.musicxml",
            "",
            '<score-partwise><part id="P1"><measure number="7"><note>',
          ),
        ],
        [],
        undefined,
        { ...stubs, toMei: undefined },
      ),
    /cut\.musicxml: The file is cut off in measure 7/,
  );
});

/** A zip archive of `files`, deflated, as a MusicXML exporter writes .mxl. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), data);
    central.push(entry, Buffer.from(name));
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const MUSICXML =
  '<score-partwise version="3.1"><part-list><score-part id="P1"><part-name>Viola</part-name></score-part></part-list><part id="P1">' +
  [1, 2]
    .map(
      (n) =>
        `<measure number="${n}">${n === 1 ? "<attributes><divisions>1</divisions><clef><sign>C</sign><line>3</line></clef></attributes>" : ""}<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure>`,
    )
    .join("") +
  "</part></score-partwise>";
const container = (path: string) =>
  `<container><rootfiles><rootfile full-path="${path}"/></rootfiles></container>`;

/** What becomes of an encoding file, read and checked as in the app. */
async function readEncoding(name: string, content: string | Buffer) {
  const { encodings } = await prepareCandidates(
    [new File([new Uint8Array(Buffer.from(content))], name)],
    [],
    undefined,
    { ...stubs, toMei: undefined, checkEncoding: undefined },
  );
  return encodings[0];
}

test("reads the score its container names out of a compressed MusicXML file", async () => {
  const { mei } = await readEncoding(
    "viola.mxl",
    zip({
      "META-INF/container.xml": container("scores/viola.xml"),
      "other.xml": "<other/>",
      "scores/viola.xml": MUSICXML,
    }),
  );
  assert.equal(mei.match(/<measure /g)!.length, 2);
  assert.match(mei, /Viola/);
});

test("refuses a compressed MusicXML file whose score or archive is cut off", async () => {
  const cut = MUSICXML.slice(0, MUSICXML.lastIndexOf("<pitch>"));
  await assert.rejects(
    readEncoding(
      "cut.mxl",
      zip({
        "META-INF/container.xml": container("score.xml"),
        "score.xml": cut,
      }),
    ),
    /cut\.mxl: The file is cut off in measure 2/,
  );
  const whole = zip({ "score.xml": MUSICXML });
  await assert.rejects(
    readEncoding("half.mxl", whole.subarray(0, whole.length / 2)),
    /half\.mxl: The compressed file is damaged or holds no score/,
  );
});

test("accepts MusicXML whose pedal lines are discontinued and resumed", async () => {
  const withPedals = (line: string) =>
    ["start", "discontinue", "resume", "stop"].reduce(
      (xml, type) =>
        xml.replace(
          "</measure></part>",
          `<direction><direction-type><pedal type="${type}" line="${line}"/></direction-type></direction><note><rest/><duration>1</duration><type>quarter</type></note></measure></part>`,
        ),
      `<!DOCTYPE score-partwise>${MUSICXML}`,
    );
  const directions = async (line: string) =>
    [
      ...(await readEncoding("pedal.musicxml", withPedals(line))).mei.matchAll(
        /<pedal[^>]*\sdir="(\w+)"/g,
      ),
    ].map((m) => m[1]);
  assert.deepEqual(await directions("yes"), ["down", "up", "down", "up"]);
  assert.deepEqual(await directions("no"), ["down", "up"]);
});

test("a printed accidental of a MusicXML file is written once", async () => {
  const { mei } = await readEncoding(
    "accidental.musicxml",
    `<!DOCTYPE score-partwise>${MUSICXML}`.replace(
      "</measure></part>",
      `<note><pitch><step>F</step><alter>1</alter><octave>4</octave></pitch><duration>1</duration><type>quarter</type><accidental>sharp</accidental></note></measure></part>`,
    ),
  );
  assert.match(mei, /\saccid="s"/);
  assert.doesNotMatch(mei, /accid\.ges/);
});

test("converts MEI before version 5 with a warning, whatever its file is called", async () => {
  const old = upload(measure(1)).replace('"5.1"', '"4.0.1"');
  for (const name of ["old.mei", "old.xml"]) {
    const { mei, warning } = await readEncoding(name, old);
    assert.doesNotMatch(mei, /meiversion="4/);
    assert.match(warning ?? "", /^Converted from MEI 4\.0\.1/);
  }
  const { warning } = await readEncoding("new.mei", upload(measure(1)));
  assert.equal(warning, undefined);
});

test("rejects an unsupported upload by name", async () => {
  await assert.rejects(
    () =>
      prepareCandidates(
        [fakeFile("notes.txt", "text/plain")],
        [],
        undefined,
        stubs,
      ),
    /Unsupported file: notes\.txt/,
  );
});

test("rejects when there is nothing to prepare", async () => {
  await assert.rejects(
    () => prepareCandidates([], [], undefined, stubs),
    /No images or encodings/,
  );
});

test("fetches canvas previews a few at a time, keeping the manifest order", async () => {
  const canvases = canvasList(10);
  let inFlight = 0;
  let peak = 0;
  const fetchFn = async (input: RequestInfo | URL) => {
    peak = Math.max(peak, ++inFlight);
    // Answer in reverse: a later canvas comes back before an earlier one.
    const nth = canvasNumber(input);
    await new Promise((resolve) => setTimeout(resolve, (11 - nth) * 2));
    inFlight--;
    return delivered(`canvas-${nth}`);
  };
  const { candidates } = await previews(canvases, fetchFn);
  assert.ok(peak > 1, "previews are fetched in parallel");
  assert.ok(
    peak <= IIIF_PREVIEW_REQUESTS,
    `expected at most ${IIIF_PREVIEW_REQUESTS} requests in flight, saw ${peak}`,
  );
  assert.deepEqual(
    markersOf(candidates),
    canvases.map((_, i) => `canvas-${i + 1}`),
  );
});

test("spaces relay requests inside the broker's per-second budget", async () => {
  const canvases = canvasList(30);
  // A virtual clock: waiting advances it rather than spending the time asked for.
  let now = 0;
  const starts: number[] = [];
  const fetchFn = async () => {
    starts.push(now);
    return delivered("canvas");
  };
  await previews(canvases, fetchFn, {
    wait: async (ms: number) => {
      now += ms;
    },
  });
  assert.equal(starts.length, canvases.length);
  for (const start of starts) {
    const inSecond = starts.filter(
      (at) => at >= start && at < start + 1000,
    ).length;
    assert.ok(
      inSecond <= IIIF_REQUESTS_PER_SECOND,
      `expected at most ${IIIF_REQUESTS_PER_SECOND} requests in any second, saw ${inSecond}`,
    );
  }
});

test("waits longer and re-attempts a refused canvas, keeping the ones already fetched", async () => {
  const canvases = canvasList(12);
  const waits: number[] = [];
  let refusedOnce = false;
  const fetchFn = async (input: RequestInfo | URL) => {
    const nth = canvasNumber(input);
    if (nth === 7 && !refusedOnce) {
      refusedOnce = true;
      return refused(429);
    }
    return delivered(`canvas-${nth}`);
  };
  const { candidates } = await previews(canvases, fetchFn, {
    wait: async (ms: number) => {
      waits.push(ms);
    },
  });
  assert.deepEqual(
    markersOf(candidates),
    canvases.map((_, i) => `canvas-${i + 1}`),
  );
  const pacingInterval = 1000 / IIIF_REQUESTS_PER_SECOND;
  assert.ok(
    waits.some((ms) => ms > pacingInterval),
    `expected a wait longer than the ${pacingInterval}ms pacing interval, got ${waits.join(", ")}`,
  );
});

test("names the server that refused a canvas, and re-attempts the relay’s own refusal", async () => {
  const canvas = { service: null, url: "https://iiif.example/missing" };
  // One status must not read the same from both sides: a relayed 429 is the
  // source rationing its own service, the relay's own is this application's
  // cap. An error the relay raises before reaching out carries no marker.
  // Only the relay's own refusal is re-attempted before giving up.
  const cases: Array<[string, Response, RegExp, boolean]> = [
    [
      "refused by the relay",
      refused(429),
      /too many requests to the image relay .*\(429\)/,
      true,
    ],
    ["relayed 429", relayed(429), /source server returned 429/, false],
    ["unmarked 502", failed(502), /the image relay answered 502/, false],
    [
      "relayed 404",
      relayed(404),
      /Could not fetch the IIIF image at https:\/\/iiif\.example\/missing: the source server returned 404\./,
      false,
    ],
  ];
  for (const [label, res, pattern, reattempted] of cases) {
    let requests = 0;
    await assert.rejects(
      () =>
        previews([canvas], async () => {
          requests++;
          return res.clone();
        }),
      pattern,
      label,
    );
    assert.equal(requests > 1, reattempted, `${label}: ${requests} requests`);
  }
});

test("does not re-attempt a canvas or a manifest past the relay's daily limit", async () => {
  let requests = 0;
  const fetchFn = async () => {
    requests++;
    return dailyLimited();
  };
  await assert.rejects(
    () => previews([{ service: null, url: "https://iiif.example/p" }], fetchFn),
    /Could not fetch the IIIF image at https:\/\/iiif\.example\/p: this account has reached today's limit for IIIF downloads/,
  );
  assert.equal(requests, 1);
  requests = 0;
  await assert.rejects(
    () =>
      fetchIiifCanvases(MANIFEST, "/auth", {
        fetchFn,
        wait: async () => {},
      }),
    /today's limit for IIIF downloads/,
  );
  assert.equal(requests, 1);
});

test("stops fetching previews when the source delivers no canvas", async () => {
  const canvases = canvasList(40);
  let requests = 0;
  const fetchFn = async () => {
    requests++;
    return relayed(503);
  };
  await assert.rejects(() => previews(canvases, fetchFn), /returned 503/);
  assert.ok(
    requests <= 2 * IIIF_PREVIEW_REQUESTS,
    `expected the pass to stop, but it made ${requests} requests`,
  );
});

test("offers a canvas the source did not deliver as a page without a preview", async () => {
  const canvases = canvasList(6);
  const fetchFn = async (input: RequestInfo | URL) =>
    decodeURIComponent(String(input)).includes("/img/1/")
      ? relayed(504)
      : new Response(new Blob(["x"]));
  const { candidates } = await previews(canvases, fetchFn);
  assert.deepEqual(
    candidates.map((c) => c.preview !== null),
    [false, true, true, true, true, true],
  );
  assert.match(candidates[0].failure ?? "", /source server returned 504/);
  assert.equal(candidates[0].label, "Page 1");
  assert.equal(candidates[1].failure, undefined);
});

test("stops at a failure of the relay itself although other canvases loaded", async () => {
  const canvases = canvasList(6);
  const fetchFn = async (input: RequestInfo | URL) =>
    decodeURIComponent(String(input)).includes("/img/6/")
      ? dailyLimited()
      : new Response(new Blob(["x"]));
  await assert.rejects(
    () => previews(canvases, fetchFn),
    /today's limit for IIIF downloads/,
  );
});

test("fetches the preview of one canvas again", async () => {
  const preview = await fetchCanvasPreview(service("https://iiif.example/p"), {
    ...stubs,
    fetchFn: async () => new Response(new Blob(["x"])),
    brokerUrl: "/auth",
  });
  assert.ok(preview instanceof Blob);
  await assert.rejects(
    () =>
      fetchCanvasPreview(service("https://iiif.example/p"), {
        ...stubs,
        fetchFn: async () => relayed(504),
        brokerUrl: "/auth",
      }),
    /source server returned 504/,
  );
});

test("refuses to fetch IIIF canvases without a broker to relay through", async () => {
  const fetchFn = async () => {
    throw new Error("must not reach the network");
  };
  await assert.rejects(
    () =>
      prepareCandidates(
        [],
        [service("https://iiif.example/img/1")],
        undefined,
        {
          ...stubs,
          fetchFn,
        },
      ),
    /broker URL is required/,
  );
});

test("wraps a IIIF URL in the broker relay, escaping the target", () => {
  assert.equal(
    iiifProxyUrl("https://iiif.example/a?b=1&c=2", "/auth"),
    "/auth/iiif?url=https%3A%2F%2Fiiif.example%2Fa%3Fb%3D1%26c%3D2",
  );
});

// --- Committing the chosen pages -------------------------------------------

/** The candidates of an upload, so a subset of them can be resolved. */
async function candidatesOf(
  files: File[],
  canvases: IiifCanvas[] = [],
  options = {},
): Promise<PageCandidate[]> {
  const { candidates } = await prepareCandidates(files, canvases, undefined, {
    ...stubs,
    ...options,
  });
  return candidates;
}

test("numbers the chosen pages across the sequence, in the order given", async () => {
  const pages = await candidatesOf([
    fakeFile("scan.pdf", "application/pdf"),
    fakeFile("extra.png", "image/png"),
  ]);
  const images = await resolvePages([pages[2], pages[0]], undefined, stubs);
  assert.deepEqual(
    images.map((i) => i.path),
    ["sources/img/01.png", "sources/img/02.jpg"],
  );
});

test("renders only the chosen pages of a PDF, in one pass over it", async () => {
  const passes: PdfRenderOptions[] = [];
  const pages = await candidatesOf([fakeFile("scan.pdf", "application/pdf")]);
  const renderPdf = async (file: File, options: PdfRenderOptions) => {
    passes.push(options);
    return stubs.renderPdf(file, options);
  };
  // Chosen out of order: the pass over the document still goes forwards.
  const images = await resolvePages([pages[1], pages[0]], undefined, {
    ...stubs,
    renderPdf,
  });
  assert.equal(passes.length, 1, "one pass over the document");
  assert.deepEqual(passes[0].pages, [1, 2]);
  assert.equal(
    passes[0].scale,
    300 / 72,
    "committed pages are rasterised at 300dpi",
  );
  assert.equal(images.length, 2);
});

test("fetches a chosen canvas at full size, and an unchosen one not at all", async () => {
  const pages = await candidatesOf(
    [],
    [
      service("https://iiif.example/img/1"),
      service("https://iiif.example/img/2"),
    ],
    { fetchFn: okFetch().fetchFn, brokerUrl: "/auth" },
  );
  const { requested, fetchFn } = okFetch();
  const [image] = await resolvePages([pages[1]], undefined, {
    ...stubs,
    fetchFn,
    brokerUrl: "/auth",
  });
  assert.equal(image.iiif, "https://iiif.example/img/2");
  assert.equal(requested.length, 1);
  assert.ok(
    requested[0].includes(encodeURIComponent("img/2")),
    "the chosen canvas",
  );
  assert.ok(
    requested[0].includes(encodeURIComponent("/full/max/0/default.jpg")),
    `expected a full-size request, got ${requested[0]}`,
  );
});

test("commits an upload byte-for-byte, keeping its type", async () => {
  const file = fakeFile("big.png", "image/png");
  const pages = await candidatesOf([file]);
  const images = await resolvePages(pages, undefined, {
    ...stubs,
    downscale: async () => assert.fail("a committed page is never downscaled"),
  });
  assert.equal(images[0].path, "sources/img/01.png");
  assert.equal(images[0].blob, file);
  assert.equal(images[0].iiif, undefined);
});

test("reads the EXIF orientation of a JPEG in either byte order", () => {
  assert.equal(exifOrientation(jpeg(tiff(6, true))), 6);
  assert.equal(exifOrientation(jpeg(tiff(8, false))), 8);
  assert.equal(exifOrientation(jpeg(tiff(1, false))), 1);
});

test("reads the EXIF orientation of a PNG eXIf chunk", () => {
  assert.equal(exifOrientation(png(tiff(3, false))), 3);
});

test("an image without readable EXIF counts as upright", () => {
  assert.equal(exifOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xda])), 1);
  assert.equal(exifOrientation(new Uint8Array()), 1);
  assert.equal(exifOrientation(jpeg(tiff(9, true))), 1, "out of range");
  assert.equal(
    exifOrientation(jpeg(tiff(6, true)).subarray(0, 30)),
    1,
    "truncated",
  );
});

test("re-encodes an upload upright when its orientation is not 1", async () => {
  const file = fakeFile("photo.png", "image/png", "", png(tiff(6, true)));
  const upright = blob("upright");
  const pages = await candidatesOf([file]);
  const images = await resolvePages(pages, undefined, {
    ...stubs,
    upright: async (b) => (assert.equal(b, file), upright),
  });
  assert.equal(images[0].path, "sources/img/01.jpg");
  assert.equal(images[0].blob, upright);
});

test("commits an upright JPEG byte-for-byte", async () => {
  const file = fakeFile("photo.jpg", "image/jpeg", "", jpeg(tiff(1, true)));
  const pages = await candidatesOf([file]);
  const images = await resolvePages(pages, undefined, {
    ...stubs,
    upright: async () => assert.fail("an upright image is not re-encoded"),
  });
  assert.equal(images[0].path, "sources/img/01.jpg");
  assert.equal(images[0].blob, file);
});

test("a serviceless canvas commits with the extension of the bytes fetched", async () => {
  const canvas: IiifCanvas = { service: null, url: "https://ex/plain.png" };
  const fetchFn = async () =>
    ({
      ok: true,
      blob: async () => ({ marker: "whole", type: "image/png" }),
    }) as unknown as Response;
  const pages = await candidatesOf([], [canvas], {
    fetchFn,
    brokerUrl: "/auth",
  });
  const images = await resolvePages(pages, undefined, {
    ...stubs,
    fetchFn,
    brokerUrl: "/auth",
  });
  assert.equal(images[0].path, "sources/img/01.png");
});

test("fetches a manifest and returns its canvases", async () => {
  const manifest = v3Manifest("https://iiif.example/img/9");
  const fetchFn = async () => Response.json(manifest);
  assert.deepEqual(
    await fetchIiifCanvases(MANIFEST, "/auth", {
      fetchFn,
    }),
    [{ service: "https://iiif.example/img/9", url: "" }],
  );
});

test("re-attempts a manifest the relay refused", async () => {
  const manifest = v3Manifest("https://iiif.example/img/9");
  const waits: number[] = [];
  let requests = 0;
  const fetchFn = async () =>
    ++requests === 1 ? refused(429) : Response.json(manifest);
  assert.deepEqual(
    await fetchIiifCanvases(MANIFEST, "/auth", {
      fetchFn,
      wait: async (ms) => void waits.push(ms),
    }),
    [{ service: "https://iiif.example/img/9", url: "" }],
  );
  assert.equal(requests, 2);
  assert.equal(waits.length, 1);
});

test("names the server that refused a manifest", async () => {
  await assert.rejects(
    () =>
      fetchIiifCanvases(MANIFEST, "/auth", {
        fetchFn: async () => refused(429),
        wait: async () => {},
      }),
    /Could not fetch the IIIF manifest at https:\/\/iiif\.example\/manifest: too many requests to the image relay/,
  );
  await assert.rejects(
    () =>
      fetchIiifCanvases(MANIFEST, "/auth", {
        fetchFn: async () => relayed(404),
      }),
    /the source server returned 404/,
  );
});

test("reports a manifest with no canvases rather than committing nothing", async () => {
  const fetchFn = async () => Response.json({});
  await assert.rejects(
    () => fetchIiifCanvases(MANIFEST, "/auth", { fetchFn }),
    /contains no page images/,
  );
});

test("blobToBase64 preserves arbitrary bytes", async () => {
  assert.equal(
    await blobToBase64(new Blob([new Uint8Array([0, 1, 254, 255])])),
    "AAH+/w==",
  );
});
