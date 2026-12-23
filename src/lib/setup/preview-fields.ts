// Which field of a staff stands at a place of the score definition editor's
// preview.

/** What a staff's opening shows that has a field in the form. */
export type StaffField = "name" | "clef" | "key" | "meter";

/** Left and right edge, in CSS pixels. */
type Extent = { left: number; right: number };

/** How far past the last sign a click still means it, in CSS pixels. */
const BEYOND = 6;

/**
 * The field at `x` on a staff whose lines begin at `start`: the name before
 * them, then the nearest of the clef, key and time signature drawn; null in the
 * music after them.
 */
export function fieldAt(
  x: number,
  start: number,
  signs: Partial<Record<Exclude<StaffField, "name">, Extent>>,
): StaffField | null {
  if (x < start) return "name";
  const drawn = (["clef", "key", "meter"] as const).flatMap((field) => {
    const sign = signs[field];
    // Read one by one: a DOMRect has no properties of its own to spread.
    return sign && sign.right > sign.left
      ? [{ field, left: sign.left, right: sign.right }]
      : [];
  });
  if (!drawn.length || x > Math.max(...drawn.map((s) => s.right)) + BEYOND)
    return null;
  const far = (s: Extent) => Math.max(s.left - x, x - s.right, 0);
  return drawn.reduce((a, b) => (far(b) < far(a) ? b : a)).field;
}

/** Puts the cursor into a field and scrolls to it, with its label, where it is
    out of view. */
export function focusField(field: Element | null | undefined) {
  if (!(field instanceof HTMLElement)) return;
  (field.closest(".mfield") ?? field).scrollIntoView({ block: "nearest" });
  // The mouse was pressed elsewhere: the focus is shown.
  field.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
}
