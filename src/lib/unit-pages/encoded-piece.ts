// A piece of two movements on two pages with an uploaded encoding, for the unit
// page of its score definition, and its pages drawn as images.

import { HEAD, upload } from "../__tests__/encoding-fixture.ts";
import {
  buildFacsimileMei,
  type PageModel,
  type ZoneModel,
} from "../mei-facsimile.ts";

const STRINGS: [string, string, number][] = [
  ["Violino I", "G", 2],
  ["Viola", "C", 3],
  ["Violino II", "G", 2],
  ["Basso", "F", 4],
  ["Continuo", "F", 4],
];

const scoreDef = (staves: [string, string, number][]) =>
  `<scoreDef keysig="1s" meter.count="3" meter.unit="4"><staffGrp>${staves
    .map(
      ([name, clef, line], i) =>
        `<staffDef n="${i + 1}" lines="5" clef.shape="${clef}" clef.line="${line}"><label>${name}</label></staffDef>`,
    )
    .join("")}</staffGrp></scoreDef>`;

/** A measure whose staves can be told apart; staff 3 rests in the first. */
function bar(m: number, staves: [string, string, number][]): string {
  const octave: Record<string, number> = { G: 4, C: 4, F: 3 };
  const music = staves.map(([, clef], s) => {
    if (m % 3 === 1 && s === 2) return "<mRest/>";
    const notes =
      s % 3 === 0 ? [4, 8, 8, 8, 8] : s % 3 === 1 ? [4, 4, 4] : [2, 4];
    return notes
      .map(
        (dur, i) =>
          `<note xml:id="m${m}s${s + 1}n${i + 1}" pname="${"gbade"[(i + s + m) % 5]}" oct="${octave[clef]}" dur="${dur}"/>`,
      )
      .join("");
  });
  const last = staves.length;
  const marks =
    m === 1
      ? `<tempo staff="${last}" tstamp="1">Allegretto</tempo>`
      : m === 2
        ? `<dynam startid="#m2s${last}n1">p</dynam><supplied><hairpin staff="${last}" tstamp="1" tstamp2="0m+3" form="cres"/></supplied>`
        : "";
  return `<measure n="${m}">${music
    .map(
      (notes, s) => `<staff n="${s + 1}"><layer n="1">${notes}</layer></staff>`,
    )
    .join("")}${marks}</measure>`;
}

/** The piece: its score after the segmentation, the encoding, whose first
    movement has `count` staves, and the names printed on the page. */
export function encodedPiece(count: number): {
  score: string;
  upload: string;
  names: string[];
} {
  const first = Array.from(
    { length: count },
    (_, i): [string, string, number] => STRINGS[i] ?? [`Voce ${i - 4}`, "G", 2],
  );
  const second: [string, string, number][] = [
    ["Flauto", "G", 2],
    ["Oboe", "G", 2],
    ...STRINGS,
  ];
  const file = upload(
    bar(1, first) + bar(2, first) + bar(3, first),
    scoreDef(first),
  ).replace(
    "</mdiv>",
    () =>
      `</mdiv><mdiv><score>${scoreDef(second)}<section>${bar(4, second)}${bar(5, second)}<scoreDef keysig="2f"/>${bar(6, second)}${bar(7, second)}<staffDef n="4" keysig="4f"/>${bar(8, second)}${bar(9, second)}<scoreDef keysig="1s" meter.count="2" meter.unit="4"/>${bar(10, second)}${bar(11, second)}${bar(12, second)}</section></score></mdiv>`,
  );
  const zones: ZoneModel[] = Array.from({ length: 12 }, (_, i) => {
    const row = Math.floor((i % 6) / 3);
    return {
      box: {
        ulx: 320 + (i % 3) * 540,
        uly: 60 + row * 1370,
        lrx: 320 + ((i % 3) + 1) * 540,
        lry: 1330 + row * 1370,
      },
      label: String(i < 3 ? i + 1 : i - 2),
      pb: i % 6 === 0,
      sb: i % 6 === 3,
      ...(i === 3 ? { division: "mdiv" as const } : {}),
    };
  });
  return {
    score: buildFacsimileMei(
      {
        headXml: HEAD,
        pages: [zones.slice(0, 6), zones.slice(6)].map((zones, p) => ({
          image: `page-${p + 1}.png`,
          width: 2000,
          height: 2800,
          zones,
        })),
      },
      { withBreaks: true },
    ),
    upload: file,
    names: ["Flauto", ...first.map(([name]) => name)].filter(
      (name) => name !== "Continuo",
    ),
  };
}

/** `page` drawn with the staves `names` in each of its systems. */
export function drawnPage(page: PageModel, names: string[]): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = page.width;
  canvas.height = page.height;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#f4eee0";
  context.fillRect(0, 0, page.width, page.height);
  context.fillStyle = context.strokeStyle = "#2e2620";
  context.lineWidth = 3;
  const line = (x1: number, y1: number, x2: number, y2: number) => {
    context.beginPath();
    context.moveTo(x1, y1);
    context.lineTo(x2, y2);
    context.stroke();
  };
  for (const { box, label } of page.zones) {
    const pitch = (box.lry - box.uly) / names.length;
    const space = Math.min(pitch / 8, 15);
    names.forEach((name, s) => {
      const top =
        box.uly +
        ((box.lry - box.uly - 4 * space) / Math.max(1, names.length - 1)) * s;
      for (let k = 0; k < 5; k++)
        line(box.ulx, top + k * space, box.lrx, top + k * space);
      context.textAlign = "right";
      context.font = `${Math.min(pitch / 3, 46)}px Times, serif`;
      if (box.ulx < 500) context.fillText(name, box.ulx - 24, top + 3 * space);
      context.textAlign = "center";
      context.fillText(
        `${s + 1}.${label}`,
        (box.ulx + box.lrx) / 2,
        top + 3 * space,
      );
    });
    line(box.ulx, box.uly, box.ulx, box.lry);
    line(box.lrx, box.uly, box.lrx, box.lry);
  }
  return new Promise((resolve) =>
    canvas.toBlob((blob) => resolve(URL.createObjectURL(blob!))),
  );
}
