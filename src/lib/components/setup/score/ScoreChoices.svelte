<!--
  What is open beside a sign of the score (ScoreSurface.choice): its choices, or
  for someone who does not edit what stands there, in a small panel that stands
  at the sign, and moves with it while the score is scrolled or drawn again. On a
  phone and an upright tablet the panel is a sheet at the window's lower edge, and
  the score moves up so that the sign stays in view above it. A press outside or
  Escape closes it. Opened with the
  keyboard, the focus goes into it and back to the sign.
-->
<script lang="ts">
  import { tick, untrack } from "svelte";
  import GroupFields from "$lib/components/GroupFields.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import { isPercussion, staffKeysig, timeOf } from "$lib/mei-facsimile.ts";
  import type { DefinitionStarts } from "$lib/setup/definition-starts.svelte.ts";
  import type { EncodingStaves } from "$lib/setup/encoding-staves.svelte.ts";
  import type { ScoreSurface } from "$lib/setup/score-surface.svelte.ts";
  import type { SetupModel } from "$lib/setup/setup-model.svelte.ts";
  import { symbolName } from "$lib/setup/setup-text.ts";
  import { formatRanges } from "$lib/util.ts";
  import { isTablature, transposes, unpitched } from "$lib/staff-edit.ts";
  import type { DefinitionPlace } from "$lib/setup/segment-definitions.ts";
  import AddChange from "./AddChange.svelte";
  import ClefChoices from "./ClefChoices.svelte";
  import JoinChoices from "./JoinChoices.svelte";
  import KeyChoices from "./KeyChoices.svelte";
  import MeasureChoices from "./MeasureChoices.svelte";
  import NameChoices from "./NameChoices.svelte";
  import ReadChoices from "./ReadChoices.svelte";
  import ScopeSwitch from "./ScopeSwitch.svelte";
  import StaffChoices from "./StaffChoices.svelte";
  import TimeChoices from "./TimeChoices.svelte";

  let {
    surface,
    model,
    defs,
    encoding = null,
    canEdit,
    sheet,
    names,
    onmeasure,
    onrequest,
  }: {
    surface: ScoreSurface;
    model: SetupModel;
    defs: DefinitionStarts;
    /** The staves of the piece's uploaded encoding; null without one. */
    encoding?: EncodingStaves | null;
    canEdit: boolean;
    /** Shows a measure on the page and in the score. */
    onmeasure: (place: DefinitionPlace) => void;
    /** The choices are a sheet at the window's lower edge. */
    sheet: boolean;
    /** The names of the staves are shown beside the score. */
    names: boolean;
    /** Asks for a change of what is open; absent for all but a reviewer. */
    onrequest?: () => void;
  } = $props();

  const choice = $derived(surface.choice);
  const staff = $derived(choice && "staff" in choice ? choice.staff : null);
  const i = $derived(staff ? surface.indexOf(staff) : -1);
  const places = $derived(surface.places);
  const several = $derived(places.length > 1 && places.includes(i));
  const staffName = $derived(staff?.label.trim() || `Staff ${i + 1}`);
  const stavesText = $derived(
    several ? `Staves ${formatRanges(places.map((k) => k + 1))}` : staffName,
  );

  const sign = $derived(
    choice?.kind === "key" || choice?.kind === "time" ? choice : null,
  );
  const inForce = $derived(sign && defs.defAt(sign.measure));
  const keyShown = $derived(
    inForce && staff && i >= 0
      ? sign?.heading && isPercussion(staff)
        ? inForce.keysig
        : staffKeysig(inForce.keysig, inForce.staves[i])
      : "0",
  );
  const timeShown = $derived.by(() => {
    if (!sign) return timeOf(model.time);
    const { measure } = sign;
    if (measure === surface.opening) return timeOf(staff?.meter ?? model.time);
    const now = defs.inForceAt(measure);
    return timeOf(now.staffMeters?.[i + 1] ?? now);
  });
  // The other staves a key for all leaves as they are.
  const ownKeys = $derived(
    sign?.kind === "key"
      ? model.staves.flatMap((s, k) =>
          surface.hasOwn("key", s, sign.measure) && k !== i && !isTablature(s)
            ? [k + 1]
            : [],
        )
      : [],
  );

  const title = $derived.by((): [string, string] => {
    if (!choice) return ["", ""];
    const at =
      sign && sign.measure !== surface.opening
        ? `measure ${defs.placeAt(sign.measure)?.label ?? ""}`
        : "";
    const whose =
      sign?.heading && model.staves.length > 1
        ? "all staves"
        : at || sign?.heading
          ? ""
          : stavesText;
    switch (choice.kind) {
      case "name":
        return sheet || !canEdit ? [`Staff ${i + 1}`, ""] : ["", ""];
      case "clef":
        return ["Clef", stavesText];
      case "key":
      case "time":
        return [
          choice.kind === "key" ? "Key signature" : "Time signature",
          [whose, at].filter(Boolean).join(", "),
        ];
      case "staff":
        return several
          ? [stavesText, ""]
          : [`Staff ${i + 1}`, staff?.label.trim() ?? ""];
      case "join":
        return [`Join staves ${choice.from + 1}–${choice.to + 1}`, ""];
      case "group":
        return [
          `${symbolName(choice.group.symbol)} ${choice.group.start}–${choice.group.end}`,
          "",
        ];
      case "measure":
        return [`Measure ${defs.placeAt(choice.measure)?.label ?? ""}`, ""];
      case "add":
        return ["Add a change", ""];
    }
  });

  // ----------------------------------------------------------- the place
  let panel = $state<HTMLElement>();
  let place = $state<{ left: number; top: number } | null>(null);
  // The sheet: how far above the window's lower edge it stands, and its greatest
  // height.
  let under = $state(0);
  let most = $state(0);
  const GAP = 7;
  const EDGE = 8;

  /** The sign of a place; without the names shown, a staff's number stands for its
      name. */
  const elementOf = (cell: string) =>
    document.querySelector<HTMLElement>(`[data-cell="${cell}"]`) ??
    document.querySelector<HTMLElement>(
      `[data-cell="${cell.replace("name", "staff")}"]`,
    );
  function anchor(): DOMRect | undefined {
    if (!choice) return undefined;
    if (choice.kind === "join")
      return document.querySelector("[data-joining]")?.getBoundingClientRect();
    if (sign?.heading) {
      const heading = document.querySelector(
        `[data-heading="${sign.kind}:${sign.measure}"]`,
      );
      if (heading) return heading.getBoundingClientRect();
    }
    const cell = surface.cellOfChoice(choice);
    return cell ? elementOf(cell)?.getBoundingClientRect() : undefined;
  }
  function put() {
    const at = anchor();
    if (!at || !panel) return;
    const { offsetWidth: w, offsetHeight: h } = panel;
    if (sheet) {
      // The keyboard on a touch screen covers the window's lower part.
      const view = window.visualViewport;
      const lower = view ? view.offsetTop + view.height : innerHeight;
      under = Math.max(0, Math.round(innerHeight - lower));
      most = Math.round(0.62 * (view?.height ?? innerHeight));
      // Up to above the sheet, but not out of view.
      const stage = document
        .querySelector("[data-surface]")
        ?.closest(".stage")
        ?.getBoundingClientRect();
      const covered = at.bottom + surface.lift + GAP - (lower - h);
      const room = at.top + surface.lift - (stage?.top ?? at.top);
      surface.lift = Math.round(Math.max(0, Math.min(covered, room)));
      place = { left: 0, top: 0 };
      return;
    }
    const beside =
      choice?.kind === "staff" ||
      choice?.kind === "join" ||
      choice?.kind === "group";
    let left = beside ? at.right + GAP : at.left - EDGE;
    let top = beside ? at.top - EDGE : at.bottom + GAP;
    if (choice?.kind === "name") left = at.right - w;
    // Above the sign where there is no room below it.
    if (!beside && top + h > innerHeight - EDGE && at.top - h - GAP > EDGE)
      top = at.top - h - GAP;
    if (beside && left + w > innerWidth - EDGE) left = at.left - w - GAP;
    place = {
      left: Math.max(EDGE, Math.min(left, innerWidth - w - EDGE)),
      top: Math.max(EDGE, Math.min(top, innerHeight - h - EDGE)),
    };
  }
  $effect(() => {
    if (!choice || !panel) return;
    void [surface.geometry, several];
    void tick().then(put);
    const observer = new ResizeObserver(put);
    observer.observe(panel);
    addEventListener("scroll", put, true);
    addEventListener("resize", put);
    const view = window.visualViewport;
    view?.addEventListener("resize", put);
    view?.addEventListener("scroll", put);
    return () => {
      view?.removeEventListener("resize", put);
      view?.removeEventListener("scroll", put);
      observer.disconnect();
      removeEventListener("scroll", put, true);
      removeEventListener("resize", put);
    };
  });

  // The next ones are shown once they are in place.
  $effect(() => {
    if (panel) return;
    place = null;
    surface.lift = 0;
  });

  // The focus goes into the choices opened with the keyboard once they are in
  // place: to the one that is set, else to the first.
  let entered: unknown = null;
  $effect(() => {
    if (!choice) entered = null;
    if (!choice || !panel || !place) return;
    // The name is typed in the score, or in the sheet.
    const naming = choice.kind === "name";
    if (naming && !(sheet && canEdit)) return;
    const cell = surface.cellOfChoice(choice) ?? choice.kind;
    if (entered === cell) return;
    if (!naming && !untrack(() => surface.byKeyboard)) return;
    entered = cell;
    void tick().then(() => {
      if (naming) {
        const field = panel?.querySelector<HTMLInputElement>(".body input");
        field?.focus({ preventScroll: true });
        field?.select();
        return;
      }
      if (panel?.contains(document.activeElement)) return;
      const first =
        panel?.querySelector<HTMLElement>(".tile.on") ??
        panel?.querySelector<HTMLElement>(
          ".body :is(button, input, select):not(:disabled)",
        );
      first?.focus();
    });
  });

  /** Closes the choices; reached with the keyboard, the sign has the focus. */
  async function close(
    back = surface.byKeyboard || !!panel?.contains(document.activeElement),
  ) {
    if (!choice) return;
    const cell = surface.cellOfChoice(choice);
    surface.close();
    await tick();
    if (back && cell) elementOf(cell)?.focus();
  }
  /** Shows the measure whose number was typed, and goes on at its key. */
  async function show(place: DefinitionPlace) {
    surface.close();
    onmeasure(place);
    const key = `key:${place.measure}`;
    for (let i = 0; i < 40; i++) {
      await new Promise(requestAnimationFrame);
      const heading = document.querySelector<HTMLElement>(
        `[data-heading="${key}"]`,
      );
      if (heading) return heading.focus({ preventScroll: true });
    }
  }
  // A press on the score is the score's own to answer.
  function pressed(e: PointerEvent) {
    const target = e.target as Element;
    if (
      choice &&
      !panel?.contains(target) &&
      !target.closest("[data-surface], .glist")
    )
      void close();
  }
</script>

<svelte:window
  onpointerdowncapture={pressed}
  onkeydowncapture={(e) => {
    if (e.key !== "Escape" || !choice) return;
    // A list open in the choices closes first.
    if (e.target instanceof Element && e.target.closest(".glist")) return;
    e.preventDefault();
    e.stopPropagation();
    void close();
  }}
/>

{#if choice}
  <div
    class="popover choices {choice.kind}"
    class:bottom={sheet}
    role="dialog"
    aria-label={title.filter(Boolean).join(", ") || `${staffName}: name`}
    bind:this={panel}
    style:left={sheet ? null : `${place?.left ?? 0}px`}
    style:top={sheet ? null : `${place?.top ?? 0}px`}
    style:bottom={sheet ? `${under}px` : null}
    style:max-height={sheet && most ? `${most}px` : null}
    style:visibility={place ? null : "hidden"}
  >
    {#if title[0]}
      <div class="head">
        <h3>
          {title[0]}{#if title[1]}<span>{title[1]}</span>{/if}
        </h3>
        <button
          type="button"
          class="btn btn-icon btn-small"
          aria-label="Close"
          title="Close (Esc)"
          onclick={() => close()}><Icon name="close" /></button
        >
      </div>
    {/if}
    <div class="body">
      {#if !canEdit}
        <ReadChoices
          {choice}
          {model}
          {defs}
          {encoding}
          onhide={choice.kind === "staff" &&
          model.staves.length - model.hiddenStaves.length > 1
            ? () => surface.hideStaves([i])
            : undefined}
          onrequest={onrequest &&
            (() => {
              onrequest();
              surface.close();
            })}
        />
      {:else if choice.kind === "name"}
        {@const { staff } = choice}
        <NameChoices
          {staff}
          pitch={model.pitch}
          name={staffName}
          source={encoding ? encoding.sourceText(staff) : ""}
          onname={sheet ? (name) => surface.typeName(staff, name) : undefined}
          onenter={() => surface.nextName(staff)}
          onclose={() => void close(true)}
        />
      {:else if choice.kind === "clef"}
        {@const { staff } = choice}
        <ClefChoices
          {staff}
          onclef={(value) => surface.setClef(staff, value)}
          onlines={(lines) => surface.setLines(staff, lines)}
        />
      {:else if sign && staff}
        {#if sign.kind === "key"}
          <KeyChoices
            value={keyShown}
            onchoose={(key) =>
              surface.setKey(staff, sign.measure, key, sign.scope)}
          />
        {:else}
          {#key `${sign.measure} ${i} ${sign.scope}`}
            <TimeChoices
              value={timeShown}
              onchoose={(time) =>
                surface.setTime(staff, sign.measure, time, sign.scope)}
            />
          {/key}
        {/if}
        {#if sign.kind === "key" && isPercussion(staff) && !sign.heading}
          <p class="hint">
            For {several ? "these staves" : "this staff"} only. A percussion staff
            does not follow the key of the others.
          </p>
        {:else if model.staves.length > 1 && !sign.heading}
          <ScopeSwitch
            scope={sign.scope}
            staves={several ? stavesText : "This staff only"}
            onscope={(scope) => (surface.choice = { ...sign, scope })}
          />
        {/if}
        {#if sign.kind === "key" && sign.scope === "all"}
          {#if transposes(staff) && !unpitched(staff)}
            <p class="hint">
              As {staffName} is written. Every staff follows by its transposition.
            </p>
          {/if}
          {#if ownKeys.length}
            <p class="hint">
              {ownKeys.length > 1 ? "Staves" : "Staff"}
              {formatRanges(ownKeys)}
              {ownKeys.length > 1 ? "keep their own" : "keeps its own"}.
            </p>
          {/if}
        {/if}
      {:else if choice.kind === "staff"}
        {@const { staff } = choice}
        <StaffChoices
          {surface}
          {model}
          encoded={!!encoding}
          onname={names
            ? undefined
            : () => surface.open({ kind: "name", staff })}
          keys={!sheet}
        />
      {:else if choice.kind === "join"}
        {@const { from, to } = choice}
        <JoinChoices
          staves={model.staves}
          {from}
          {to}
          problem={surface.joinProblem(from, to)}
          onrange={(from, to) => (surface.choice = { kind: "join", from, to })}
          onchoose={(symbol) => surface.join(from, to, symbol)}
        />
      {:else if choice.kind === "measure"}
        {@const { measure } = choice}
        <MeasureChoices
          {defs}
          {measure}
          onremove={() => surface.removeChange(measure)}
        />
      {:else if choice.kind === "add"}
        <AddChange
          onenter={(label) => {
            const place = surface.measureNamed(label);
            if (!place) return false;
            void show(place);
            return true;
          }}
        />
      {:else if choice.kind === "group"}
        {@const g = choice.group}
        {@const options = (end: "start" | "end") =>
          model.staves.map((_, n) => ({
            value: n + 1,
            label: `${n + 1}`,
            disabled: !model.fitsWith(g, { [end]: n + 1 }),
          }))}
        <GroupFields
          unit="staff"
          from={g.start}
          to={g.end}
          fromOptions={options("start")}
          toOptions={options("end")}
          onfrom={(v) => (g.start = v)}
          onto={(v) => (g.end = v)}
          symbol={g.symbol}
          onsymbol={(v) => (g.symbol = v)}
          braceDisabled={!model.fitsWith(g, { symbol: "brace" })}
          label={g.label}
          onlabelinput={(v) => (g.label = v)}
          barThru={g.barThru}
          onbarthru={(v) => (g.barThru = v)}
          oneInstrument={g.oneInstrument}
          ononeinstrument={(v) => model.setOneInstrument(g, v)}
          onremove={() => surface.removeGroup(g)}
          removeLabel={`Remove the ${symbolName(g.symbol).toLowerCase()} over staves ${g.start}–${g.end}`}
        />
      {/if}
    </div>
  </div>
{/if}

<style>
  .choices {
    position: fixed;
    z-index: var(--z-popover);
    box-sizing: border-box;
    width: 320px;
    max-width: calc(100vw - 16px);
    max-height: calc(100vh - 16px);
    overflow-y: auto;
    padding: 12px;
    color: var(--ink);
    font: 13px/1.4 var(--font);
  }
  /* A sheet at the window's lower edge, over the side panel's. */
  .choices.bottom {
    inset: auto 0 0;
    width: 100%;
    max-width: 560px;
    max-height: 62vh;
    margin-inline: auto;
    padding: 14px 16px max(16px, env(safe-area-inset-bottom));
    border-radius: 16px 16px 0 0;
    border-bottom: 0;
  }
  .choices.bottom :global(:is(.tile, .menu button)) {
    min-height: 40px;
  }
  .choices.staff:not(.bottom) {
    width: 236px;
  }
  .choices.time:not(.bottom) {
    width: 272px;
  }
  .choices:is(.measure, .add):not(.bottom) {
    width: 264px;
  }
  .choices.join:not(.bottom) {
    width: 300px;
  }
  .choices.group:not(.bottom) {
    width: 340px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 26px;
    margin-bottom: 10px;
  }
  h3 {
    flex: 1;
    min-width: 0;
    margin: 0;
    font: 600 13.5px/1.3 var(--font);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  h3 span {
    margin-left: 6px;
    font-size: 12.5px;
    font-weight: 400;
    color: var(--ink-soft);
  }
  /* The parts of the choices, which are components of their own. */
  .choices :global(.tiles) {
    display: grid;
    gap: 4px;
  }
  .choices :global(.tiles + .tiles) {
    margin-top: 4px;
  }
  .choices :global(.tiles.two) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .choices :global(.tiles.four) {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .choices :global(.tiles.seven) {
    grid-template-columns: repeat(7, minmax(0, 1fr));
  }
  .choices :global(.tile) {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    min-width: 0;
    min-height: 36px;
    padding: 4px 2px;
    font: 600 12.5px/1.15 var(--font);
    font-variant-numeric: tabular-nums;
    color: var(--ink);
    background: var(--soft);
    border: 0;
    border-radius: 8px;
    cursor: pointer;
  }
  .choices :global(.tile small) {
    font: 400 11px/1.2 var(--font);
    text-align: center;
  }
  @media (hover: hover) {
    .choices :global(.tile:hover:not(:disabled):not(.on)) {
      background: var(--soft-hover);
    }
  }
  .choices :global(.tile.on) {
    color: var(--st-on);
    background: var(--st-tint);
  }
  .choices :global(.tile:disabled) {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .choices :global(.line) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 10px;
  }
  .choices :global(.line.other) {
    justify-content: flex-start;
  }
  .choices :global(.seg.wide) {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    margin-top: 10px;
  }
  .choices :global(.seg.wide > button) {
    justify-content: center;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .choices :global(:is(.hint, .problem)) {
    margin: 8px 0 0;
    font-size: 12px;
    line-height: 1.4;
    color: var(--ink-soft);
  }
  .choices :global(.problem) {
    color: var(--danger);
  }
</style>
