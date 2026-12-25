<!--
  The score definition editor's score: the opening of the movement and its
  changes, drawn as they stand in the score, and edited in place. The headings
  above it set a sign for all staves; every name, clef, key and time signature is a
  button that opens its choices (ScoreChoices), the names and staff numbers stay
  at the left while the row is scrolled sideways. A staff's number opens what can be
  done with it, a drag over the numbers selects several; a drag beside the staves
  joins them; the handle moves a staff, the + between two adds one.
  Keyboard: one place takes the Tab key, the arrow keys go from sign to sign.
-->
<script lang="ts">
  import { tick } from "svelte";
  import Icon from "$lib/components/Icon.svelte";
  import Notice, { splitMessage } from "$lib/components/Notice.svelte";
  import { keysigText, soundsText } from "$lib/transposition.ts";
  import {
    openingTimes,
    staffKeysig,
    type StaffGroupModel,
    type StaffModel,
  } from "$lib/mei-facsimile.ts";
  import type { DefinitionStarts } from "$lib/setup/definition-starts.svelte.ts";
  import type { EncodingStaves } from "$lib/setup/encoding-staves.svelte.ts";
  import {
    cellOf,
    groupCell,
    type Extent,
    type ScoreSurface,
  } from "$lib/setup/score-surface.svelte.ts";
  import type { DefinitionPlace } from "$lib/setup/segment-definitions.ts";
  import type { SetupEditor } from "$lib/setup/setup-editor.svelte.ts";
  import { meterTypeOf, meterValidOf } from "$lib/setup/score-def.ts";
  import { meterText, symbolName } from "$lib/setup/setup-text.ts";
  import {
    clefText,
    isTablature,
    transOf,
    transposes,
    unpitched,
  } from "$lib/staff-edit.ts";
  import { groupDepth } from "$lib/staff-groups.ts";
  import { zoomGestures } from "$lib/zoom-gestures.ts";

  let {
    editor,
    surface,
    defs,
    encoding = null,
    canEdit,
    sectionAt = () => "",
    pages,
    zoom,
    onmeasure,
    sheet,
    names,
    touch,
    off,
  }: {
    editor: SetupEditor;
    surface: ScoreSurface;
    defs: DefinitionStarts;
    /** The staves of the piece's uploaded encoding; null without one. */
    encoding?: EncodingStaves | null;
    canEdit: boolean;
    /** The name of the section that starts at a measure; '' for none. */
    sectionAt?: (measure: number) => string;
    /** The scrolling element of the pages: while both are level the score moves
        with it, and scrolling the score scrolls it. */
    pages: HTMLElement | null;
    /** The zoom a gesture on the score sets, that of the pages. */
    zoom: { get: () => number; set: (zoom: number) => void };
    /** Shows a measure of the row on the page. */
    onmeasure: (place: DefinitionPlace) => void;
    /** The choices are a sheet, which holds the field of the name too. */
    sheet: boolean;
    /** The names stand before the staves, else their numbers alone. */
    names: boolean;
    /** A touch screen: a staff is moved and added in the choices of its number. */
    touch: boolean;
    /** The page is shown alone. */
    off: boolean;
  } = $props();

  const { model, preview, staffList } = $derived(editor);
  const { reorder } = $derived(staffList);
  const geometry = $derived(surface.geometry);
  const choice = $derived(surface.choice);
  // The heading the choices for all staves were opened from, else the place.
  const openHeading = $derived(
    choice && "heading" in choice && choice.heading
      ? `${choice.kind}:${choice.measure}`
      : null,
  );
  const open = $derived(
    choice && !openHeading ? surface.cellOfChoice(choice) : null,
  );
  const follow = $derived(preview.levelled ? pages : null);
  const size = $derived(preview.previewSize);
  // The names are as large as beside the printed staves, within what is legible
  // and what a row holds.
  const nameSize = $derived.by(() => {
    const lines = geometry?.staves.map((s) => s.bottom - s.top) ?? [];
    return Math.round(
      Math.min(19, Math.max(12.5, 0.85 * Math.max(0, ...lines))),
    );
  });
  // The height of the lines below a name: its transposition, its short name.
  const SUB_LINE = 12.6;
  const SHORT_LINE = 13.2;
  const LANE = $derived(names ? 48 : 34);
  /** The column of the staff's handle and number. */
  const numbers = $derived(!names ? 28 : touch ? 34 : 48);
  // The room before the drawing that the braces, brackets and the column for
  // joining staves need.
  const lead = $derived(Math.max(0, LANE - (geometry?.start ?? LANE)));
  const grandLower = $derived(
    model.staves.map((_, i) =>
      model.groups.some((g) => g.oneInstrument && g.start <= i && i < g.end),
    ),
  );

  // Per measure of the row, the values in force and what is drawn anew there.
  const columns = $derived(
    (geometry?.columns ?? []).flatMap((column, k) => {
      const def = defs.defAt(column.measure);
      const before = k ? defs.defAt(geometry!.columns[k - 1].measure) : null;
      return def && def.staves.length === model.staves.length
        ? [{ ...column, def, before, first: k === 0 }]
        : [];
    }),
  );
  type Column = (typeof columns)[number];
  const keyAt = ({ def }: Pick<Column, "def">, i: number) =>
    isTablature(def.staves[i]) ? "0" : staffKeysig(def.keysig, def.staves[i]);
  const timeAt = ({ def }: Pick<Column, "def">, i: number) => {
    const times = openingTimes(def);
    return meterText(times.staffMeters?.[i + 1] ?? times);
  };
  /** Whether staff `i` gets a time signature here that cannot be read: the
      submission is refused for it. */
  const badTime = (column: Column, i: number) => {
    const times = openingTimes(column.def);
    const { meterSym, meterCount } = times.staffMeters?.[i + 1] ?? times;
    return (
      !emptyTime(column, i) && !meterValidOf(meterTypeOf(meterSym), meterCount)
    );
  };
  const emptyKey = (column: Column, i: number) =>
    column.before
      ? keyAt(column, i) === keyAt({ def: column.before }, i)
      : keyAt(column, i) === "0";
  const emptyTime = (column: Column, i: number) =>
    !!column.before && timeAt(column, i) === timeAt({ def: column.before }, i);

  const inNamedGroup = (i: number) =>
    model.groups.some((g) => g.label.trim() && g.start <= i + 1 && i < g.end);
  const nameOf = (i: number) => {
    const label = model.staves[i].label.trim();
    return `Staff ${i + 1}${label ? `, ${label}` : ""}`;
  };
  const subText = (i: number) => {
    const staff = model.staves[i];
    return [
      transposes(staff) && !unpitched(staff)
        ? `sounds ${soundsText(transOf(staff))}`
        : "",
      encoding && staff.source && encoding.moved.has(i)
        ? `moved, encoding staff ${staff.source}`
        : "",
    ]
      .filter(Boolean)
      .join(" · ");
  };
  /** The short name of a staff where its row, `height` high, has a line for it
      besides those of the name and of `sub`. */
  const shortName = (staff: StaffModel, sub: string, height: number) =>
    height - 4 >= 1.1 * nameSize + (sub ? SUB_LINE : 0) + SHORT_LINE
      ? (staff.labelAbbr?.trim() ?? "")
      : "";
  // The names' column is as wide as they need, within bounds: the staves' names
  // at its right edge, the name of a group before those of its staves. A short
  // name takes the room there is.
  const pen = document.createElement("canvas").getContext("2d");
  const widthOf = (text: string, font: string) => {
    if (!pen || !text) return 0;
    pen.font = font;
    return pen.measureText(text).width;
  };
  const nameWidth = (text: string) =>
    widthOf(text.trim(), `${nameSize}px "Times New Roman", serif`);
  const staffWidths = $derived(
    model.staves.map((staff, i) =>
      Math.max(
        nameWidth(staff.label),
        widthOf(subText(i), "10.5px system-ui, sans-serif") * 1.04,
      ),
    ),
  );
  /** The groups with a name, and how much of the column their staves take. */
  const namedGroups = $derived(
    model.groups
      .filter((g) => g.label.trim())
      .map((group) => {
        const inside = Math.max(
          ...staffWidths.slice(group.start - 1, group.end),
        );
        return { group, right: inside && Math.ceil(inside) + 10 };
      }),
  );
  const namesWidth = $derived.by(() => {
    if (!names) return numbers;
    const least = numbers + 16;
    const needed = Math.max(
      least + 86,
      least + Math.max(0, ...staffWidths),
      ...namedGroups.map(
        ({ group, right }) => least + right + nameWidth(group.label),
      ),
    );
    return Math.round(Math.min(290, 0.62 * preview.sheetW, needed));
  });
  const width = (e: Extent) => `${Math.max(0, e.right - e.left)}px`;

  // -------------------------------------------------------- the name field
  let field = $state<HTMLInputElement>();
  const naming = $derived(choice?.kind === "name" ? choice.staff : null);
  $effect(() => {
    // Another staff's field is another element; this one is there once the score
    // is drawn.
    if (!naming || !field) return;
    field.focus({ preventScroll: true });
    field.select();
    field.scrollIntoView({ block: "nearest" });
  });

  // --------------------------------------------- the measure of the page
  // The measure of the row that belongs to the page is brought into view beside
  // the names once it is drawn, again with another page or measure and at another
  // size.
  let shown = "";
  $effect(() => {
    const measure = surface.measureInView;
    const column = geometry?.columns.find((c) => c.measure === measure);
    const [staff] = geometry?.staves ?? [];
    const now = column
      ? `${measure} ${Math.round(2 * (staff.bottom - staff.top))}`
      : "";
    if (shown === now) return;
    shown = now;
    if (!column) return;
    void tick().then(() => {
      const el = preview.sheetEl;
      if (!el) return;
      const first = column === geometry?.columns[0];
      const left = lead + column.extent.left;
      const right = lead + column.extent.right + 40;
      const room = el.clientWidth - namesWidth;
      if (left < el.scrollLeft || right > el.scrollLeft + room)
        el.scrollLeft = first ? 0 : left - 12;
    });
  });
  // A heading reached with the keyboard is scrolled into view with its column.
  function headFocused(e: FocusEvent) {
    const el = preview.sheetEl;
    const head = e.target as HTMLElement;
    if (!el || !head.matches(":focus-visible")) return;
    const left = lead + head.offsetLeft;
    const right = left + head.offsetWidth + 8;
    const room = el.clientWidth - namesWidth;
    if (left < el.scrollLeft) el.scrollLeft = left - 8;
    else if (right > el.scrollLeft + room) el.scrollLeft = right - room;
  }
  function clickMeasure(column: Column, e: MouseEvent) {
    const cell = `measure:${column.measure}`;
    if (open === cell) return surface.close();
    const place = defs.placeAt(column.measure);
    if (place && surface.selectedMeasure !== column.measure) onmeasure(place);
    if (!column.first)
      surface.open({ kind: "measure", measure: column.measure }, keyboard(e));
  }

  // ------------------------------------------------------- pointer and keys
  let scrolled = $state(0);
  // The buttons below the last staff take their height from the score's.
  let sheetH = $state(0);
  let belowH = $state(0);
  const below = $derived(
    names && !!geometry && (surface.restaffable || !!encoding?.unused.length),
  );
  $effect(() => {
    preview.sheetH = Math.max(0, sheetH - (below ? belowH : 0));
  });
  // A press with the mouse on a number selects, one beside the staves joins, and
  // the staves it is dragged over are taken with it; the end of an open group is
  // dragged to another staff.
  let drag = $state.raw<
    | { kind: "select" | "join"; from: number; y: number }
    | { kind: "start" | "end"; group: StaffGroupModel; y: number }
    | null
  >(null);
  let dragged = false;
  // A finger's last place while it drags the score, and the page with it.
  let pan: { x: number; y: number } | null = null;

  const staffAt = (y: number): number | null => {
    const top = notation?.getBoundingClientRect().top;
    if (top === undefined || !geometry) return null;
    const { staves } = geometry;
    return (staves.find((s) => y - top < s.to) ?? staves.at(-1))?.staff ?? null;
  };
  let notation = $state<HTMLElement>();

  function press(kind: "select" | "join", i: number, e: PointerEvent) {
    dragged = false;
    if (canEdit && e.pointerType === "mouse" && e.button === 0)
      drag = { kind, from: i, y: e.clientY };
  }
  function moved(e: PointerEvent) {
    if (!drag) return;
    if (!(e.buttons & 1)) {
      released();
      return;
    }
    if (!dragged && Math.abs(e.clientY - drag.y) < 5) return;
    const to = staffAt(e.clientY);
    if (to === null) return;
    dragged = true;
    if ("group" in drag) {
      const { group, kind } = drag;
      surface.dragging = true;
      if (group[kind] !== to + 1 && model.fitsWith(group, { [kind]: to + 1 }))
        group[kind] = to + 1;
      return;
    }
    if (drag.kind === "select") {
      surface.close();
      surface.select(drag.from, to);
    } else
      surface.open({
        kind: "join",
        from: Math.min(drag.from, to),
        to: Math.max(drag.from, to),
      });
  }
  function released() {
    if (!drag) return;
    const { kind } = drag;
    drag = null;
    surface.dragging = false;
    // The click that ends the drag comes at once, if it comes.
    setTimeout(() => (dragged = false));
    const [first] = surface.places;
    if (dragged && kind === "select" && surface.places.length > 1)
      surface.open({ kind: "staff", staff: model.staves[first] });
  }
  /** Whether a click ends a drag and does nothing itself. */
  function endsDrag() {
    const was = dragged;
    dragged = false;
    return was;
  }
  const keyboard = (e: MouseEvent) => e.detail === 0;

  function clickNumber(i: number, e: MouseEvent) {
    if (endsDrag()) return;
    if (e.shiftKey) surface.extendTo(i);
    else if (open === cellOf("staff", i)) return surface.close();
    else surface.select(i);
    surface.open({ kind: "staff", staff: model.staves[i] }, keyboard(e));
  }
  function clickLane(i: number, e: MouseEvent) {
    if (endsDrag()) return;
    const n = model.staves.length;
    if (n < 2) return;
    const from = Math.min(i, n - 2);
    surface.open({ kind: "join", from, to: from + 1 }, keyboard(e));
  }
  function clickSign(cell: string, e: MouseEvent) {
    if (open === cell) return surface.close();
    const [kind, at, measure] = cell.split(":");
    const i = Number(at);
    if (kind === "key" || kind === "time")
      surface.openSign(kind, i, Number(measure), keyboard(e));
    else
      surface.open(
        { kind: kind as "name" | "clef", staff: model.staves[i] },
        keyboard(e),
      );
  }

  const ARROWS: Record<string, [number, number]> = {
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
  };
  const focusCell = (cell: string) =>
    document.querySelector<HTMLElement>(`[data-cell="${cell}"]`)?.focus();
  async function keydown(e: KeyboardEvent) {
    const target = e.target as HTMLElement;
    const { cell } = target.dataset;
    // The field of a name keeps its keys.
    if (!cell || target.matches("input") || e.ctrlKey || e.metaKey) return;
    const [kind, at, measure] = cell.split(":");
    const i = kind === "group" ? null : Number(at);
    const arrow = ARROWS[e.key];
    if (arrow) {
      e.preventDefault();
      if (e.altKey) {
        const [, dy] = arrow;
        const to = (i ?? -1) + dy;
        if (i === null || !dy || to < 0 || to >= model.staves.length) return;
        if (!surface.restaffable) return;
        surface.moveStaff(i, dy as -1 | 1);
        surface.focused = cell.replace(`:${i}`, `:${to}`);
        await tick();
      } else surface.focused = surface.next(cell, ...arrow);
      focusCell(surface.focused);
      return;
    }
    if (e.altKey || !canEdit) return;
    if (/^g$/i.test(e.key) && i !== null) {
      e.preventDefault();
      const from = Math.min(i, model.staves.length - 2);
      if (from >= 0) surface.open({ kind: "join", from, to: from + 1 }, true);
    } else if (
      /^(Delete|Backspace)$/.test(e.key) &&
      (kind === "group" ||
        (kind === "staff" && surface.restaffable) ||
        (measure && defs.changeAt(Number(measure))))
    ) {
      e.preventDefault();
      if (measure) surface.removeChange(Number(measure));
      else if (kind === "group") {
        const group = model.groups.find((g) => groupCell(g) === cell);
        if (group) surface.removeGroup(group);
      } else if (i !== null)
        surface.removeStaves(surface.places.includes(i) ? surface.places : [i]);
      surface.focused = cellOf("name", 0);
      await tick();
      focusCell(surface.focused);
    }
  }
</script>

<svelte:window
  onpointermove={moved}
  onpointerup={released}
  onpointercancel={released}
/>

{#snippet sign(
  kind: "clef" | "key" | "time",
  i: number,
  at: Extent,
  text: string,
  empty: boolean,
  column?: Column,
  bad = false,
)}
  {@const cell = cellOf(kind, i, column?.measure)}
  {@const word =
    kind === "clef"
      ? "clef"
      : kind === "key"
        ? "key signature"
        : "time signature"}
  {@const keyless = canEdit && kind === "key" && isTablature(model.staves[i])}
  {@const where = column && !column.first ? `, measure ${column.label}` : ""}
  <button
    type="button"
    class="cell"
    class:empty
    class:bad
    class:here={canEdit &&
      !!column &&
      column.measure === surface.selectedMeasure}
    class:open={open === cell}
    data-cell={cell}
    tabindex={surface.focused === cell ? 0 : -1}
    aria-disabled={keyless || undefined}
    style:left="{at.left}px"
    style:width={width(at)}
    aria-label={`${nameOf(i)}${where}: ${word}, ${text}`}
    aria-haspopup="dialog"
    title={keyless
      ? "A tablature staff has no key signature."
      : `${canEdit ? `Change the ${word}` : word[0].toUpperCase() + word.slice(1)}: ${text}`}
    onfocus={() => (surface.focused = cell)}
    onclick={(e) => !keyless && clickSign(cell, e)}
  ></button>
{/snippet}

<section
  class="scorecol"
  class:off
  class:touch
  aria-label="Score"
  data-surface
  style:--names="{namesWidth}px"
  style:--numbers="{numbers}px"
>
  <div class="heads">
    {#if geometry && columns.length}
      <div class="fixed">{names ? "Name" : ""}</div>
      <div
        class="moving"
        style:transform="translateX({lead - scrolled}px)"
        onfocusin={headFocused}
      >
        <span style:left="{geometry.start - LANE}px" style:width="{LANE - 10}px"
          >{names ? "Group" : ""}</span
        >
        <span
          class="clefhead"
          style:left="{geometry.clef.left}px"
          style:width={width(geometry.clef)}>Clef</span
        >
        {#each columns as column (column.measure)}
          {#each ["key", "time"] as const as kind (kind)}
            {@const at = column[kind]}
            {#if column.first || canEdit}
              <svelte:element
                this={canEdit ? "button" : "span"}
                role={canEdit ? "button" : undefined}
                type={canEdit ? "button" : undefined}
                class:headbtn={canEdit}
                class:open={openHeading === `${kind}:${column.measure}`}
                data-heading={`${kind}:${column.measure}`}
                tabindex={canEdit && column.first ? 0 : -1}
                style:left="{at.left + 2}px"
                style:width="{Math.max(0, at.right - at.left - 4)}px"
                title={canEdit
                  ? `The ${kind} signature of all staves${column.first ? "" : ` from measure ${column.label} on`}`
                  : undefined}
                onclick={canEdit
                  ? (e: MouseEvent) =>
                      openHeading === `${kind}:${column.measure}`
                        ? surface.close()
                        : surface.openHeading(kind, column.measure, keyboard(e))
                  : undefined}>{kind === "key" ? "Key" : "Time"}</svelte:element
              >
            {/if}
          {/each}
          {@const cell = `measure:${column.measure}`}
          {@const section = sectionAt(column.measure)}
          <button
            type="button"
            class="headbtn measure"
            class:on={column.measure === surface.selectedMeasure}
            class:open={open === cell}
            data-cell={cell}
            style:left="{column.time.right + 6}px"
            style:max-width="{Math.max(
              0,
              column.extent.right - column.time.right - 8,
            )}px"
            aria-label={`Measure ${column.label}${section ? `, ${section}` : ""}`}
            aria-haspopup={column.first ? undefined : "dialog"}
            title={`Measure ${column.label}${section ? `, ${section}` : ""}. ${canEdit && !column.first ? "Show it on the page, or remove its change" : "Show it on the page"}`}
            onclick={(e) => clickMeasure(column, e)}
            ><b>{column.label}</b>{#if section}<span>{section}</span
              >{/if}</button
          >
        {/each}
        {#if canEdit}
          <button
            type="button"
            class="headbtn"
            class:open={open === "add"}
            data-cell="add"
            style:left="{columns.at(-1)!.extent.right + 8}px"
            style:width="28px"
            aria-label="Add a change of key or time signature"
            aria-haspopup="dialog"
            title="Add a change of key or time signature at another measure"
            onclick={(e) =>
              open === "add"
                ? surface.close()
                : surface.open({ kind: "add" }, keyboard(e))}
            ><Icon name="plus" /></button
          >
        {/if}
      </div>
    {/if}
  </div>
  {#if !model.groupsValid}
    <p class="note waiting">Fix the staff groups to see the score.</p>
  {:else if preview.previewError}
    <Notice tone="err" {...splitMessage(preview.previewError)} live={false} />
  {:else if !preview.previewSvg}
    <p class="note waiting">Rendering…</p>
  {/if}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="sheet rowsheet"
    class:follow={!!follow}
    class:gone={!preview.previewSvg || !model.groupsValid}
    bind:this={preview.sheetEl}
    bind:clientWidth={preview.sheetW}
    bind:clientHeight={sheetH}
    onscroll={(e) => (scrolled = e.currentTarget.scrollLeft)}
    onkeydown={keydown}
    onclick={(e) => {
      // Beside the signs: lets go of what is open or selected.
      if ((e.target as Element).closest("button, input") || endsDrag()) return;
      surface.close();
    }}
    onpointerdown={(e) => {
      if (follow && e.pointerType !== "mouse")
        pan = { x: e.clientX, y: e.clientY };
    }}
    onpointermove={(e) => {
      if (!follow || !pan) return;
      follow.scrollTop += pan.y - e.clientY;
      e.currentTarget.scrollLeft += pan.x - e.clientX;
      pan = { x: e.clientX, y: e.clientY };
    }}
    onpointerup={() => (pan = null)}
    onpointercancel={() => (pan = null)}
    onwheel={(e) => {
      if (follow && !e.ctrlKey && !e.metaKey && !e.shiftKey)
        follow.scrollTop += e.deltaY;
    }}
    {@attach zoomGestures({
      get: () => zoom.get(),
      set: (z) => zoom.set(z),
      onpinchstart: () => (pan = null),
    })}
  >
    <div class="rows">
      <div class="content" style:margin-top="{size?.offset ?? 0}px">
        <div class="drawing" style:margin-left="{lead}px" bind:this={notation}>
          <div
            class="notation"
            style:width={size ? `${size.width}px` : null}
            style:height={geometry ? `${geometry.height}px` : null}
          >
            <!-- Rendered by Verovio and sanitised in verovio-render.ts. -->
            <!-- eslint-disable-next-line svelte/no-at-html-tags -->
            {@html preview.previewSvg}
          </div>
          {#if geometry}
            {@const shown = columns.find(
              (c) => c.measure === surface.selectedMeasure,
            )}
            {#if shown && columns.length > 1}
              <div
                class="shown"
                style:left="{shown.extent.left}px"
                style:width="{shown.extent.right - shown.extent.left}px"
                style:top="{geometry.staves[0].from}px"
                style:height="{geometry.staves.at(-1)!.to -
                  geometry.staves[0].from}px"
              ></div>
            {/if}
            {#each geometry.staves as place (place.staff)}
              {@const i = place.staff}
              {@const staff = model.staves[i]}
              {#if staff}
                <!-- svelte-ignore a11y_no_static_element_interactions -->
                <div
                  class="row"
                  class:pointed={preview.hoveredStaff === i}
                  class:selected={surface.selected.has(staff)}
                  style:top="{place.from}px"
                  style:height="{place.to - place.from}px"
                  onmouseenter={() => (preview.hoveredStaff = i)}
                  onmouseleave={() => (preview.hoveredStaff = null)}
                >
                  {#if canEdit && model.staves.length > 1}
                    <button
                      type="button"
                      class="lane"
                      tabindex="-1"
                      style:left="{geometry.start - LANE}px"
                      style:width="{LANE - 10}px"
                      aria-label={`${nameOf(i)}: join with a brace or bracket`}
                      title="Drag over the staves a brace or bracket joins, or click"
                      onpointerdown={(e) => press("join", i, e)}
                      onclick={(e) => clickLane(i, e)}
                    ></button>
                  {/if}
                  {@render sign(
                    "clef",
                    i,
                    geometry.clef,
                    clefText(staff),
                    false,
                  )}
                  {#each columns as column (column.measure)}
                    {@render sign(
                      "key",
                      i,
                      column.key,
                      keysigText(keyAt(column, i)),
                      emptyKey(column, i),
                      column,
                    )}
                    {@render sign(
                      "time",
                      i,
                      column.time,
                      timeAt(column, i),
                      emptyTime(column, i),
                      column,
                      badTime(column, i),
                    )}
                  {/each}
                  {#if encoding && !staff.source}
                    <span
                      class="emptymark"
                      style:left="{(columns[0]?.time.right ?? 0) +
                        ((columns[0]?.extent.right ?? 0) -
                          (columns[0]?.time.right ?? 0)) /
                          2}px"
                      title="The encoding lacks this staff. It is filled in the encoding task."
                      >empty</span
                    >
                  {/if}
                </div>
              {/if}
            {/each}
            {#each model.ordered as group (group)}
              {@const inside = geometry.staves.filter(
                (s) => s.staff + 1 >= group.start && s.staff + 1 <= group.end,
              )}
              {@const cell = groupCell(group)}
              {#if inside.length > 1}
                <button
                  type="button"
                  class="group"
                  class:open={open === cell}
                  data-cell={cell}
                  tabindex={surface.focused === cell ? 0 : -1}
                  style:left="{geometry.start -
                    25 -
                    (groupDepth(model.groups, group) === 0 &&
                    model.groups.some(
                      (g) =>
                        groupDepth(model.groups, g) > 0 &&
                        g.start >= group.start &&
                        g.end <= group.end,
                    )
                      ? 11
                      : 0)}px"
                  style:top="{inside[0].top - 4}px"
                  style:height="{inside.at(-1)!.bottom - inside[0].top + 8}px"
                  aria-label={`${symbolName(group.symbol)}, staves ${group.start} to ${group.end}`}
                  aria-haspopup={canEdit ? "dialog" : undefined}
                  title={`${symbolName(group.symbol)} over staves ${group.start}–${group.end}`}
                  onfocus={() => (surface.focused = cell)}
                  onclick={(e) => {
                    if (open === cell) surface.close();
                    else surface.open({ kind: "group", group }, keyboard(e));
                  }}
                ></button>
              {/if}
            {/each}
            {#if canEdit && choice?.kind === "group"}
              {@const { group } = choice}
              {@const inside = geometry.staves.filter(
                (s) => s.staff + 1 >= group.start && s.staff + 1 <= group.end,
              )}
              {#if inside.length > 1}
                {#each ["start", "end"] as const as kind (kind)}
                  <!-- The fields of the group's choices are the way without a drag. -->
                  <!-- svelte-ignore a11y_no_static_element_interactions -->
                  <span
                    class="groupend"
                    style:left="{geometry.start - 13}px"
                    style:top="{kind === 'start'
                      ? inside[0].top
                      : inside.at(-1)!.bottom}px"
                    title="Drag to the group's {kind === 'start'
                      ? 'first'
                      : 'last'} staff"
                    onpointerdown={(e) => {
                      if (e.button !== 0) return;
                      e.preventDefault();
                      e.stopPropagation();
                      dragged = false;
                      drag = { kind, group, y: e.clientY };
                    }}
                  ></span>
                {/each}
              {/if}
            {/if}
            {#if choice?.kind === "join"}
              {@const from = geometry.staves.find(
                (s) => s.staff >= choice.from,
              )}
              {@const to = geometry.staves.findLast(
                (s) => s.staff <= choice.to,
              )}
              {#if from && to}
                <div
                  class="joining"
                  data-joining
                  style:left="{geometry.start - LANE}px"
                  style:width="{LANE - 10}px"
                  style:top="{from.from + 2}px"
                  style:height="{Math.max(0, to.to - from.from - 4)}px"
                ></div>
              {/if}
            {/if}
          {/if}
        </div>

        <!-- The names, numbers and handles; they stay while the row is scrolled. -->
        <div class="fixed names" style:font-size="{nameSize}px">
          {#if geometry}
            <ol bind:this={staffList.list}>
              {#each model.staves as staff, i (staff)}
                {@const place = geometry.staves.find((s) => s.staff === i)}
                {@const cell = cellOf("name", i)}
                {@const sub = subText(i)}
                {@const short = place
                  ? shortName(staff, sub, place.to - place.from)
                  : ""}
                <li
                  class="staffrow"
                  class:gone={!place}
                  class:pointed={preview.hoveredStaff === i}
                  class:selected={surface.selected.has(staff)}
                  class:dragged={reorder.dragging === i && reorder.picked < 0}
                  class:picked={reorder.picked === i}
                  style:top="{place?.from ?? 0}px"
                  style:height="{place ? place.to - place.from : 0}px"
                  onmouseenter={() => (preview.hoveredStaff = i)}
                  onmouseleave={() => (preview.hoveredStaff = null)}
                >
                  {#if surface.restaffable && !touch}
                    <button
                      type="button"
                      class="handle staffgrip"
                      tabindex="-1"
                      aria-label={`${nameOf(i)}: move`}
                      title={staffList.handleTitle(i)}
                      onpointerdown={(e) => reorder.down(i, e)}
                      onpointermove={(e) => reorder.pointerMove(e)}
                      onpointerup={() => reorder.up()}
                      onpointercancel={() => reorder.up()}
                      onclick={() => reorder.click(i)}
                      ><Icon name="grip" /></button
                    >
                  {/if}
                  <button
                    type="button"
                    class="number"
                    class:open={open === cellOf("staff", i)}
                    data-cell={cellOf("staff", i)}
                    tabindex={surface.focused === cellOf("staff", i) ? 0 : -1}
                    aria-label={nameOf(i)}
                    aria-haspopup={canEdit ? "dialog" : undefined}
                    title={canEdit
                      ? "Move, hide or remove this staff. Drag over the numbers or Shift-click to select several."
                      : undefined}
                    onfocus={() => (surface.focused = cellOf("staff", i))}
                    onpointerdown={(e) => press("select", i, e)}
                    onclick={(e) => clickNumber(i, e)}>{i + 1}</button
                  >
                  {#if !names}{:else if naming === staff && place && canEdit && !sheet}
                    <input
                      class="namefield"
                      type="text"
                      bind:this={field}
                      data-cell={cell}
                      value={staff.label}
                      placeholder="Name"
                      autocomplete="off"
                      autocorrect="off"
                      spellcheck="false"
                      aria-label={`Staff ${i + 1}: name`}
                      oninput={(e) =>
                        surface.typeName(staff, e.currentTarget.value)}
                      onkeydown={(e) => {
                        // In Safari the Enter that confirms composed text comes
                        // after the composition, with the key code of one.
                        if (
                          e.key === "Enter" &&
                          !e.isComposing &&
                          e.keyCode !== 229
                        ) {
                          e.preventDefault();
                          // The name is a step of its own in the undo history.
                          e.currentTarget.blur();
                          surface.nextName(staff);
                        } else if (e.key === "Tab" && !e.shiftKey) {
                          const next = document.querySelector<HTMLElement>(
                            ".choices.name :is(input, select)",
                          );
                          if (!next) return;
                          e.preventDefault();
                          next.focus();
                        }
                      }}
                    />
                  {:else}
                    <button
                      type="button"
                      class="cell name"
                      class:empty={!staff.label.trim()}
                      data-cell={cell}
                      tabindex={surface.focused === cell ? 0 : -1}
                      aria-label={`Staff ${i + 1}: name, ${staff.label.trim() || "none"}${staff.labelAbbr?.trim() ? `, short name ${staff.labelAbbr.trim()}` : ""}${sub ? `, ${sub}` : ""}`}
                      aria-haspopup={canEdit ? "dialog" : undefined}
                      title={canEdit
                        ? "Change the name or the transposition"
                        : undefined}
                      onfocus={() => (surface.focused = cell)}
                      onclick={(e) => clickSign(cell, e)}
                      >{#if staff.label.trim()}<span class="label"
                          >{staff.label}</span
                        >{:else if canEdit && !grandLower[i] && !inNamedGroup(i)}<span
                          class="none">Name</span
                        >{/if}{#if short}<span class="shortname">{short}</span
                        >{/if}{#if sub}<small>{sub}</small>{/if}</button
                    >
                  {/if}
                </li>
                {#if surface.canAdd && place && !touch}
                  <li class="between" style:top="{place.from}px">
                    <button
                      type="button"
                      tabindex="-1"
                      aria-label={`Add a staff above staff ${i + 1}`}
                      title="Add a staff here"
                      onclick={() => surface.addStaff(i)}
                      ><Icon name="plus" size={12} /></button
                    >
                  </li>
                {/if}
              {/each}
            </ol>
            {#each names ? namedGroups : [] as { group, right } (group)}
              {@const inside = geometry.staves.filter(
                (s) => s.staff + 1 >= group.start && s.staff + 1 <= group.end,
              )}
              {#if inside.length}
                {@const cell = groupCell(group)}
                <button
                  type="button"
                  class="groupname"
                  class:open={open === cell}
                  tabindex="-1"
                  title={canEdit
                    ? "Change the name or the group"
                    : `${symbolName(group.symbol)} over staves ${group.start}–${group.end}`}
                  style:right="{6 + right}px"
                  style:max-width="{Math.max(
                    0,
                    namesWidth - right - numbers - 12,
                  )}px"
                  style:top="{(inside[0].top + inside.at(-1)!.bottom) / 2}px"
                  onclick={(e) =>
                    open === cell
                      ? surface.close()
                      : surface.open({ kind: "group", group }, keyboard(e))}
                  >{group.label}</button
                >
              {/if}
            {/each}
          {/if}
        </div>
      </div>
      {#if below}
        <div
          class="below"
          bind:offsetHeight={belowH}
          style:width="{preview.sheetW}px"
        >
          {#if surface.restaffable}
            <button
              type="button"
              class="btn btn-small"
              disabled={!surface.canAdd}
              title={encoding
                ? "Add an empty staff below the last one: one the encoding lacks."
                : "Add a staff below the last one."}
              onclick={() => surface.addStaff(model.staves.length)}
              ><Icon name="plus" />Add staff</button
            >
          {/if}
          {#if encoding?.unused.length}
            <span class="unused"
              >Not used:
              {#each encoding.unused as { n, staff } (n)}
                <button
                  type="button"
                  class="btn btn-small"
                  disabled={!surface.canAdd}
                  title="Put this staff of the encoding back where it stood"
                  aria-label={`Use encoding staff ${n}${staff.label ? `, ${staff.label}` : ""}`}
                  onclick={() => encoding.use(n)}
                  ><Icon name="plus" />{staff.label || `Staff ${n}`}</button
                >
              {/each}</span
            >
          {/if}
        </div>
      {/if}
    </div>
  </div>
  {#if preview.hiddenCount}
    <button
      type="button"
      class="btn btn-small press-touch showall"
      title={`${preview.hiddenCount} of the staves ${preview.hiddenCount === 1 ? "is" : "are"} hidden in this view only.`}
      onclick={model.showAllStaves}><Icon name="eye" />Show all staves</button
    >
  {/if}
</section>

<style>
  .scorecol {
    /* On the paper, which is light in both themes, the stage's solid tone. */
    --tint: color-mix(in srgb, var(--st-solid) 5%, transparent);
    --tint-row: color-mix(in srgb, var(--st-solid) 10%, transparent);
    --tint-on: color-mix(in srgb, var(--st-solid) 19%, transparent);
    position: relative;
    flex: 1 1 0;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    user-select: none;
    -webkit-user-select: none;
  }
  .scorecol.off {
    display: none;
  }
  /* ------------------------------------------------------------ headings */
  /* A band on the sheet's upper edge, as high as the line above the page. */
  .heads {
    position: relative;
    flex: none;
    height: 30px;
    overflow: clip;
    font: 600 11.5px var(--font);
    color: var(--ink-soft);
    background: var(--band);
    border: 1px solid var(--line-input);
    border-bottom-color: var(--line);
  }
  .heads .fixed {
    position: absolute;
    inset: 0 auto 0 0;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    box-sizing: border-box;
    width: var(--names);
    padding-right: 6px;
    background: var(--band);
  }
  .moving {
    position: absolute;
    inset: 0 auto 0 var(--names);
  }
  .moving > :global(*) {
    position: absolute;
    top: 2px;
    display: flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    height: 24px;
    padding: 0;
    font: inherit;
    color: inherit;
    white-space: nowrap;
  }
  .moving > :global(.headbtn) {
    color: var(--ink);
    background: var(--soft);
    border: 0;
    border-radius: var(--radius-pill);
    cursor: pointer;
  }
  @media (hover: hover) {
    .moving > :global(.headbtn:hover) {
      color: var(--st-on);
      background: var(--st-tint);
    }
  }
  .moving > .clefhead {
    padding-left: 4px;
  }
  .moving > .measure {
    justify-content: flex-start;
    gap: 5px;
    min-width: 28px;
    padding: 0 9px;
    overflow: hidden;
    font-weight: 400;
  }
  .measure span {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .moving > .headbtn:is(.on, .open) {
    color: var(--st-on);
    background: var(--st-tint);
  }
  .measure b {
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  /* --------------------------------------------------------------- sheet */
  .rowsheet {
    position: relative;
    flex: 1 1 0;
    min-height: 0;
    overflow: auto;
    color: rgb(var(--paper-ink));
    padding-top: 9px;
    border-top: 0;
    box-shadow: var(--shadow-paper);
    touch-action: pan-x pan-y;
    overscroll-behavior: contain;
  }
  .rowsheet.follow {
    overflow-y: hidden;
    touch-action: none;
  }
  .rowsheet.gone {
    visibility: hidden;
  }
  .rows {
    width: max-content;
    min-width: 100%;
  }
  .content {
    display: flex;
    flex-direction: row-reverse;
    justify-content: flex-end;
  }
  .drawing {
    position: relative;
    flex: none;
    padding-right: 44px;
  }
  /* The measure selected on the page. */
  .shown {
    position: absolute;
    background: var(--tint);
    pointer-events: none;
  }
  /* The drawing up to the last staff: the spacer below it is cut off. */
  .notation {
    overflow: hidden;
  }
  .notation > :global(svg) {
    display: block;
    width: 100%;
    height: auto;
  }
  /* Verovio's class is also that of a line of text (.note, ui.css). */
  .notation :global(g.note) {
    color: inherit;
  }
  .notation :global(g.staff[id^="spacer-"]) {
    visibility: hidden;
  }
  .fixed.names {
    position: sticky;
    left: 0;
    z-index: 2;
    flex: none;
    width: var(--names);
    background: var(--facsimile-paper);
  }
  /* ---------------------------------------------------------------- rows */
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .row,
  .staffrow {
    position: absolute;
    left: 0;
    right: 0;
  }
  .staffrow {
    display: grid;
    grid-template-columns: 24px 24px minmax(0, 1fr);
    align-items: center;
  }
  :is(.row, .staffrow).selected {
    background: var(--tint-row);
  }
  .staffrow.dragged,
  .staffrow.picked {
    background: var(--tint-on);
  }
  /* On a touch screen the number stands alone, as wide as a finger needs. */
  .touch .staffrow {
    grid-template-columns: 0 var(--numbers) minmax(0, 1fr);
  }
  .staffrow.gone {
    display: none;
  }
  .cell,
  .number,
  .lane,
  .group {
    padding: 0;
    font: inherit;
    color: inherit;
    background: none;
    border: 0;
    border-radius: 6px;
    cursor: pointer;
  }
  .cell {
    position: absolute;
    top: 2px;
    bottom: 2px;
  }
  .cell:not(.empty) {
    background: var(--tint);
  }
  .cell.bad {
    box-shadow: inset 0 0 0 1.5px var(--danger-line);
  }
  .cell[aria-disabled="true"] {
    background: none;
    cursor: default;
  }
  .pointed .cell:not([aria-disabled="true"]) {
    background: var(--tint-row);
  }
  .cell.open,
  .number.open,
  .group.open {
    background: var(--tint-on);
    box-shadow: inset 0 0 0 1.5px var(--st-solid);
  }
  @media (hover: hover) {
    :is(.pointed .cell, .number, .group, .lane):hover:not(:disabled) {
      background: var(--tint-on);
    }
  }
  /* A place where no sign is printed is outlined while its staff is pointed at,
     its measure is selected on the page or it has the focus. */
  .cell.empty::after {
    content: "";
    position: absolute;
    inset: 4px 3px;
    border: 1px dashed var(--line-strong);
    border-radius: 5px;
    opacity: 0;
  }
  :is(.pointed, .selected) .cell.empty:not([aria-disabled="true"])::after,
  .cell.empty.here:not([aria-disabled="true"])::after,
  .cell.empty:focus-visible::after {
    opacity: 1;
  }
  /* --------------------------------------------------------------- names */
  .cell.name {
    position: relative;
    inset: auto;
    grid-column: 3;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    justify-content: center;
    box-sizing: border-box;
    min-width: 0;
    height: calc(100% - 4px);
    padding: 0 6px;
    font-family: "Times New Roman", Times, serif;
    line-height: 1.1;
    overflow: hidden;
  }
  .cell.name :is(.label, .shortname, small, .none) {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cell.name :is(small, .shortname) {
    color: #4d5468;
  }
  .cell.name small {
    font: 10.5px/1.2 var(--font);
  }
  .cell.name .shortname {
    font-size: 12px;
  }
  .cell.name .none {
    font: 12px var(--font);
    color: #666d83;
  }
  .namefield {
    grid-column: 3;
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    height: 30px;
    padding: 0 6px;
    font-family: "Times New Roman", Times, serif;
    font-size: max(14px, 1em);
    text-align: right;
    color: inherit;
    background: var(--facsimile-paper);
    border: 1.5px solid var(--st-solid);
    border-radius: 6px;
    outline: 3px solid var(--tint-on);
    user-select: text;
    -webkit-user-select: text;
  }
  .number {
    grid-column: 2;
    height: 100%;
    font: 600 11px var(--font);
    font-variant-numeric: tabular-nums;
    color: #666d83;
    touch-action: manipulation;
  }
  :is(.pointed, .selected) .number {
    color: var(--st-solid);
  }
  .handle {
    grid-column: 1;
    display: grid;
    place-items: center;
    height: calc(100% - 6px);
    padding: 0;
    color: #666d83;
    background: none;
    border: 0;
    border-radius: 6px;
    opacity: 0;
    cursor: grab;
    touch-action: none;
  }
  .staffrow:is(.pointed, .dragged, .picked) .handle,
  .handle:focus-visible {
    opacity: 1;
  }
  .between {
    position: absolute;
    left: 0;
    z-index: 1;
    opacity: 0;
  }
  .between button {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    margin-top: -12px;
    padding: 0;
    color: var(--st-solid);
    background: none;
    border: 0;
    cursor: pointer;
  }
  .between button :global(svg) {
    padding: 2px;
    background: var(--facsimile-paper);
    border-radius: 50%;
    box-shadow: 0 0 0 1px var(--line-strong);
  }
  /* The line where the staff will stand. */
  .between button::after {
    content: "";
    position: absolute;
    left: 22px;
    top: -1px;
    width: calc(var(--names) + 60px);
    height: 2px;
    background: var(--st-solid);
    opacity: 0;
    pointer-events: none;
  }
  .staffrow.pointed + .between,
  .staffrow.pointed + .between + .staffrow + .between,
  .between:hover {
    opacity: 1;
  }
  @media (hover: hover) {
    .between button:hover :global(svg) {
      color: #fff;
      background: var(--st-solid);
    }
    .between button:hover::after {
      opacity: 1;
    }
  }
  .groupname {
    position: absolute;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    transform: translateY(-50%);
    padding: 0 2px;
    font:
      1em "Times New Roman",
      Times,
      serif;
    color: inherit;
    background: var(--facsimile-paper);
    border: 0;
    border-radius: 6px;
    cursor: pointer;
  }
  .groupname.open {
    box-shadow: 0 0 0 1.5px var(--st-solid);
  }
  @media (hover: hover) {
    .groupname:hover {
      background:
        linear-gradient(var(--tint-on), var(--tint-on)), var(--facsimile-paper);
    }
  }
  /* -------------------------------------------------------------- groups */
  .lane {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 0;
    cursor: crosshair;
    touch-action: manipulation;
  }
  .group {
    position: absolute;
    width: 24px;
  }
  .groupend {
    position: absolute;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    margin: -12px 0 0 -12px;
    cursor: ns-resize;
    touch-action: none;
  }
  .groupend::before {
    content: "";
    box-sizing: border-box;
    width: 13px;
    height: 13px;
    background: var(--facsimile-paper);
    border: 2px solid var(--st-solid);
    border-radius: 50%;
    box-shadow: var(--shadow-segment);
  }
  .joining {
    position: absolute;
    box-sizing: border-box;
    background: var(--tint-on);
    border: 1.5px solid var(--st-solid);
    border-radius: 6px;
    pointer-events: none;
  }
  .emptymark {
    position: absolute;
    top: 50%;
    transform: translate(-50%, -50%);
    padding: 1px 6px;
    font-size: 11px;
    line-height: 1.2;
    color: #4d5468;
    background: var(--facsimile-paper);
  }
  /* --------------------------------------------------------------- below */
  /* Below the last staff, from the names' left edge on; under a score higher than
     the sheet at the sheet's lower edge. */
  .below {
    position: sticky;
    left: 0;
    bottom: -1px;
    z-index: 3;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 16px;
    box-sizing: border-box;
    padding: 10px 6px 8px var(--numbers);
    background: linear-gradient(transparent, var(--facsimile-paper) 10px);
  }
  .below .btn {
    --btn-bg: var(--card);
    --btn-shadow: var(--shadow-lift);
  }
  .unused {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    color: var(--ink-soft);
  }
  .showall {
    position: absolute;
    top: 38px;
    right: 8px;
    --btn-bg: var(--card);
    --btn-shadow: var(--shadow-sm);
  }
  .waiting {
    padding: 12px;
  }
</style>
