// Reading the score out of a compressed MusicXML file (.mxl): a zip archive
// whose META-INF/container.xml names the score.

import { startTags, tagAttribute } from "./mei-xml.ts";

/** A zip archive's files by name, as compressed; null when it has no intact directory. */
function entriesOf(
  bytes: Uint8Array,
): Map<string, { method: number; data: Uint8Array }> | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end record: 22 bytes and a comment of up to 65535.
  let end = bytes.length - 22;
  const first = Math.max(0, end - 0xffff);
  while (end >= first && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < first) return null;
  const entries = new Map<string, { method: number; data: Uint8Array }>();
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left--) {
    if (view.getUint32(at, true) !== 0x02014b50) return null;
    const nameEnd = at + 46 + view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, nameEnd));
    const local = view.getUint32(at + 42, true);
    const start =
      local +
      30 +
      view.getUint16(local + 26, true) +
      view.getUint16(local + 28, true);
    entries.set(name, {
      method: view.getUint16(at + 10, true),
      data: bytes.subarray(start, start + view.getUint32(at + 20, true)),
    });
    at =
      nameEnd + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

/** An entry's text: UTF-16 where it starts with that byte order mark, else UTF-8. */
async function textOfEntry({
  method,
  data,
}: {
  method: number;
  data: Uint8Array;
}): Promise<string> {
  const stream = new Blob([new Uint8Array(data)]).stream();
  const bytes = new Uint8Array(
    await new Response(
      method === 8
        ? stream.pipeThrough(new DecompressionStream("deflate-raw"))
        : stream,
    ).arrayBuffer(),
  );
  const mark = bytes[0] * 256 + bytes[1];
  const encoding =
    mark === 0xfffe ? "utf-16le" : mark === 0xfeff ? "utf-16be" : "utf-8";
  return new TextDecoder(encoding).decode(bytes);
}

/**
 * The MusicXML text of a compressed file; null when the archive is damaged or
 * holds no score. An archive without a container has its first XML file taken.
 */
export async function scoreOfMxl(bytes: Uint8Array): Promise<string | null> {
  try {
    const entries = entriesOf(bytes);
    if (!entries) return null;
    const container = entries.get("META-INF/container.xml");
    const [rootfile] = container
      ? startTags(await textOfEntry(container), "rootfile")
      : [];
    const name =
      (rootfile && tagAttribute(rootfile.tag, "full-path")) ??
      [...entries.keys()].find((n) =>
        /^(?!META-INF\/).*\.(music)?xml$/i.test(n),
      );
    const score = entries.get(name ?? "");
    return score ? await textOfEntry(score) : null;
  } catch (e) {
    // Offsets outside the file, or compressed data that does not end.
    console.warn("[mxl] unreadable archive:", String(e));
    return null;
  }
}
