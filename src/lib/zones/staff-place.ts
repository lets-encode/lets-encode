// Which staff a change request of the staff layout or the staff naming
// concerns, in the words its staff field takes over.

import type { LayoutInstruments } from "../omr-layout.ts";
import { grandStaffSpans, pageSystems } from "../omr-layout.ts";
import {
  partsLabel,
  unitName,
  type NamingPage,
  type NamingUnit,
} from "../instrument-naming.ts";
import { boxNameOf, type Layer } from "./edit-pages.ts";

/** "3" or "2–3", on a page with several systems "System 2, staff 3". */
function place(system: number, systems: number, from: number, to: number) {
  const range = from === to ? `${from}` : `${from}–${to}`;
  return systems > 1
    ? `System ${system + 1}, ${from === to ? "staff" : "staves"} ${range}`
    : range;
}

/** The staff or grand staff box `z` of a page by its place, counted from the
    top of its system; a box beside no system by its number on the page. */
export function boxPlace(page: NamingPage, layer: Layer, z: number): string {
  const { systems } = pageSystems(page);
  for (const [s, system] of systems.entries()) {
    if (layer === "grandstaves") {
      const box = page.grandstaves?.[z];
      const [span] = box ? grandStaffSpans(system, [box]) : [];
      if (span)
        return `${place(s, systems.length, span.start, span.end)} (grand staff)`;
    } else {
      const at = system.findIndex((box) => box === page.staves?.[z]) + 1;
      if (at) return place(s, systems.length, at, at);
    }
  }
  const name = boxNameOf(layer);
  return `${name[0].toUpperCase()}${name.slice(1)} ${z + 1}`;
}

/** The staff or grand staff of a naming by its place and its name, as in
    "3 (Violine I)". */
export function unitPlace(
  named: LayoutInstruments,
  page: NamingPage,
  unit: NamingUnit,
): string {
  const { systems } = pageSystems(page);
  const at = unit.staves.map(
    (i) => systems[unit.system].indexOf(page.staves![i]) + 1,
  );
  const shown = unitName(named, page, unit);
  const name = shown
    ? [shown.instrument.name, partsLabel(shown.instrument, shown.staff)]
        .filter(Boolean)
        .join(" ")
    : "";
  const where = place(
    unit.system,
    systems.length,
    Math.min(...at),
    Math.max(...at),
  );
  return name ? `${where} (${name})` : where;
}
