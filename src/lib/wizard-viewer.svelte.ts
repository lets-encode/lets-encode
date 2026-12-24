// The page viewers of the setup wizard (the material pane of the steps Pages,
// Source and Pieces): their zoom, and the addresses of their page images.
//
// Both are called during a component's initialisation.

import { onDestroy } from "svelte";
import {
  fitPageZoom,
  nearFit,
  ZOOM_MAX,
  ZOOM_MIN,
} from "./components/ZoomLevel.svelte";
import { zoomGestures } from "./zoom-gestures.ts";

/** A viewer's zoom: set by ZoomLevel's buttons, by gesture or by a fit. */
export class ViewerZoom {
  /** Percent of the pane's width. */
  value = $state(100);
  fit = $state<"width" | "page" | null>(null);
  /** The pane's inner size. */
  bodyW = $state(0);
  bodyH = $state(0);
  /** The zoom at which a whole page is visible. */
  fitPage = $derived.by(() =>
    fitPageZoom(this.bodyW, this.bodyH, this.#perRow(), this.#aspects()),
  );
  #perRow: () => number;
  #aspects: () => number[];

  constructor(
    fit: "width" | "page" | null,
    perRow: () => number,
    /** Each page's height over its width; 0 until known. */
    aspects: () => number[],
  ) {
    this.fit = fit;
    this.#perRow = perRow;
    this.#aspects = aspects;
  }

  /** The attachment for the pane that scrolls the pages. */
  gestures(onpinchstart?: () => void) {
    return zoomGestures({
      get: () => this.value,
      set: (zoom) => {
        this.value = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom)));
        this.fit = null;
      },
      follow: true,
      onpinchstart,
      onpinchend: () => (this.fit = nearFit(this.value, this.fitPage)),
    });
  }
}

/**
 * The object URL of an image, the same one at every call, so an <img> keeps
 * its src through a change of the list. All are revoked together when the
 * component goes away: revoked earlier, a URL could be missing under an image
 * that has not finished decoding.
 */
export function imageUrls(): (image: Blob) => string {
  const urls = new Map<Blob, string>();
  onDestroy(() => urls.forEach((url) => URL.revokeObjectURL(url)));
  return (image) => {
    const url = urls.get(image) ?? URL.createObjectURL(image);
    urls.set(image, url);
    return url;
  };
}
