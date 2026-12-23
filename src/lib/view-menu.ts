// The menu of a page viewer's folded view options (.viewmenu, ui.css).

import type { Attachment } from "svelte/attachments";

/** Places the menu's left edge at the toolbar's ⋯ button (.viewbtn), or as far
    right as the menu fits into the element it is positioned in. */
export const atViewButton: Attachment<HTMLElement> = (menu) => {
  const button = document.querySelector(".viewbtn");
  const host = menu.offsetParent;
  if (!button || !host) return;
  const { left, width } = host.getBoundingClientRect();
  const x = button.getBoundingClientRect().left - left;
  menu.style.left = `${Math.max(0, Math.min(x, width - menu.offsetWidth))}px`;
};
