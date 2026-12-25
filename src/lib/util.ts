// Small helpers shared by the app and the automation scripts. Browser- and
// Node-safe; imports nothing.

/** Resolves after `ms` milliseconds. */
export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** A random id of 8 hex digits. */
export const shortId = (): string => crypto.randomUUID().slice(0, 8);

/** A number with its noun: "1 page", "2 pages". */
export const counted = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

/** The SHA-256 digest of `data` as lowercase hex. */
export async function sha256Hex(data: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Ascending numbers without repeats, written as ranges: [1, 2, 3, 7, 8] becomes
 * "1–3, 7–8". A run of one number stays a single number.
 */
export function formatRanges(numbers: number[]): string {
  const runs: Array<[number, number]> = [];
  for (const n of numbers) {
    const last = runs.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else runs.push([n, n]);
  }
  return runs
    .map(([from, to]) => (from === to ? `${from}` : `${from}–${to}`))
    .join(", ");
}
