// The keyboard focus when a control goes away with what it does.

import { tick } from "svelte";

/** Whether the focused control was reached with the keyboard. */
export const byKeyboard = (): boolean =>
  !!document.activeElement?.matches(":focus-visible");

/**
 * Runs `action`. Where it takes away the control the keyboard is on, the focus
 * goes to `next()`. A mouse leaves nothing focused, so the page's own keys (A,
 * D, the arrows) go on working.
 */
export async function keepFocus(
  action: () => unknown,
  next: () => HTMLOrSVGElement | null | undefined,
) {
  const keyboard = byKeyboard();
  action();
  await tick();
  if (keyboard && document.activeElement === document.body) next()?.focus();
}

/**
 * The place in a task's workspace that is shown now: the selected measure or
 * box, with `selected` also while it is not in view yet; else the first one in
 * view that takes the focus, else the first field of the panel's controls. None
 * of them submits the task.
 */
export function placeShown(selected: boolean): HTMLOrSVGElement | null {
  const desk = document.querySelector(".workmain")?.getBoundingClientRect();
  const boxes = [
    ...document.querySelectorAll<SVGElement>(
      ".workmain :is([data-box], [data-measure])[tabindex='0']",
    ),
  ];
  const inView = boxes.filter((box) => {
    const { top, bottom } = box.getBoundingClientRect();
    const middle = (top + bottom) / 2;
    return !!desk && middle > desk.top && middle < desk.bottom;
  });
  return (
    (selected ? boxes : inView).find((box) => box.matches(".selected, .sel")) ??
    inView[0] ??
    document.querySelector<HTMLElement>(
      ".spsel :is(input, select, button):not(:disabled)",
    )
  );
}
