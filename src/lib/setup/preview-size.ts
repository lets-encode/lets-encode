// The sizes of the score definition editor's preview and of the source beside
// it, computed from the rendered staves, the source's frame and the room of
// both panes. Both follow one zoom, so their staves stay level.

import {
  fitRoom,
  fittedScale,
  staffMatch,
  type FirstMeasure,
  type StaffSpan,
} from "./source-frame.ts";

/** A rendering's staves, as fractions of its width. */
export interface Rendering extends StaffSpan {
  aspect: number;
  staffHeight: number;
}

/** The source: the framed measure, its page's width in image pixels and the
    size of its pane, in CSS pixels. */
export interface SourceRoom {
  frame: FirstMeasure;
  pageWidth: number;
  width: number;
  height: number;
}

/** The automatic size draws a staff at most this high. */
const STAFF_MAX = 44;
/** The sheet's content lies inside its padding (.sheet), 9px below the top of
    the source's pane with the border. */
export const SHEET_PAD = { top: 9, x: 36, y: 16 };
/** The source is lined up with the preview unless that shrinks it below this
    share of the size at which its frame fits. */
const LEVEL_LEAST = 0.5;
/** That size counts for a frame at least this share of the page wide, one within
    a system from the page's left edge: a narrow measure, such as a pickup, fits
    larger than its staves are drawn. */
const FRAME_LEAST = 0.4;

/** The height of the source's staves in image pixels, per unit of the
    preview's width: what the source's scale is to the preview's width. */
export function scalePerWidth(r: Rendering, frame: FirstMeasure): number {
  const m = staffMatch(r, frame);
  return (m.bottom - m.top) / (m.lry - m.uly);
}

/**
 * The automatic size: the largest at which a staff is at most STAFF_MAX high,
 * the rendering fits the sheet (`room`, inside its padding) and, at the scale
 * that lines the source up, the source's frame and the preview's staves together
 * fit the source's pane: the frame's part above the first staff, then the longer
 * of its part below it and the preview's staves with a staff's height of room
 * below the last. That height is centred in the pane, which gives the place of
 * the first staff on both sides. With `pitch` each staff takes at least that
 * height, up to the sheet's width. `most` is the greatest height of a staff.
 */
export function automaticSize(
  r: Rendering,
  room: { width: number; height: number },
  source: SourceRoom | null,
  pitch = 0,
  most = STAFF_MAX,
): {
  /** The preview's width. */
  width: number;
  /** The preview's top margin. */
  offset: number;
  /** The source's scale in CSS pixels per image pixel; 0 without a source. */
  scale: number;
  /** Whether the source is lined up with the preview. */
  level: boolean;
} {
  let width = Math.min(room.width, most / Math.max(r.staffHeight, 1e-6));
  const atPitch = (w: number) =>
    pitch && r.count > 1
      ? Math.min(
          room.width,
          Math.max(w, (pitch * (r.count - 1)) / (r.lastTop - r.top)),
        )
      : w;
  if (!source) {
    width = atPitch(Math.min(width, room.height / r.aspect));
    return { width, offset: 0, scale: 0, level: false };
  }
  const { frame: box, anchor } = source.frame;
  const inner = fitRoom(source.width, source.height);
  const kw = scalePerWidth(r, source.frame);
  const above = (anchor.uly - box.uly) * kw;
  const below = Math.max(
    (box.lry - anchor.uly) * kw,
    r.bottom - r.top + r.staffHeight,
  );
  width = atPitch(
    Math.min(
      width,
      inner.width / ((box.lrx - box.ulx) * kw),
      inner.height / (above + below),
    ),
  );
  const fitted = fittedScale(box, source.width, source.height, box.ulx);
  const staffTop =
    inner.top +
    Math.max(0, (inner.height - (above + below) * width) / 2) +
    above * width;
  const narrow =
    Math.max(box.lrx, FRAME_LEAST * source.pageWidth) - (box.lrx - box.ulx);
  const like = fittedScale(box, source.width, source.height, narrow);
  const level = width * kw >= like * LEVEL_LEAST;
  return {
    width,
    offset: Math.max(0, staffTop - SHEET_PAD.top - r.top * width),
    scale: level ? width * kw : fitted,
    level,
  };
}

/**
 * The top margin that puts the preview's first staff at the height `top` of its
 * pane. The preview moves up by what does not fit below it, or until its first
 * staff has the room `keep` above it, a share of the width like the rendering's
 * own and else that for its clef, and down by the room below it; one higher than
 * the sheet (`height`, inside its padding) until its first staff is halfway
 * down. So some of it is always in view.
 */
export function levelOffset(
  r: Rendering,
  width: number,
  height: number,
  top: number,
  keep = 0.6 * r.staffHeight,
): number {
  const room = height - width * r.aspect;
  const above = Math.max(0, r.top - keep) * width;
  const least = Math.min(room, -above);
  const most = room >= 0 ? room : Math.max(0, height / 2 - r.top * width);
  const offset = top - r.top * width - SHEET_PAD.top;
  return Math.max(least, Math.min(most, offset));
}
