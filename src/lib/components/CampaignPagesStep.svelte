<!--
  Wizard step 5: which pages of the upload the campaign encodes, and in what
  order. A source is routinely larger than the part of it being encoded — a few
  pages of a long PDF, one piece out of a digitised volume — so the pages the
  previous step read are shown here as previews to choose between, and can be
  moved into reading order.

  On Continue the chosen pages are fetched or rendered at committing size — and
  only those, so an unchosen page costs nothing — and kept in the browser
  (draft-images.ts). The final step creates the campaign repository and commits
  them there with the configuration, tracking tables and piece MEIs. A setup
  continued with the pages it kept earlier never reaches this step: navigation
  skips it.
-->
<script lang="ts">
  import { onDestroy } from "svelte";
  import { auth } from "$lib/auth.svelte.ts";
  import { provider } from "$lib/forge/config.ts";
  import {
    classifyUpload,
    fetchCanvasPreview,
    resolvePages,
  } from "$lib/prepare-images.ts";
  import { followPages } from "$lib/pieces.ts";
  import {
    wizard,
    currentSetup,
    draftSnapshot,
    keepDraftImages,
    saveDraft,
    nextStep,
    previousStep,
    type PageChoice,
  } from "$lib/wizard.svelte.ts";
  import { ProgressLog } from "$lib/progress-log.svelte.ts";
  import WizardCard from "./WizardCard.svelte";
  import ProgressSteps from "./ProgressSteps.svelte";
  import ProgressBar from "./ProgressBar.svelte";
  import PagesPerRow from "./PagesPerRow.svelte";
  import ViewerToolbar from "./ViewerToolbar.svelte";
  import ZoomLevel, {
    fitPageZoom,
    nearFit,
    ZOOM_MAX,
    ZOOM_MIN,
  } from "./ZoomLevel.svelte";
  import { zoomGestures } from "$lib/zoom-gestures.ts";
  import Icon from "./Icon.svelte";
  import Notice, { splitMessage } from "./Notice.svelte";
  import { wizardLayout } from "$lib/wizard-layout.svelte.ts";

  let busy = $state(false);
  let error = $state<string | null>(null);
  // Whether reading the pages has been attempted here and stopped part way,
  // which is what makes the next press a retry of it.
  let failed = $state(false);
  const log = new ProgressLog();

  // Fewer pages than the row would hold show one row at its widest; a long
  // source packs more per row. Phones and tablets, whose pane is narrow,
  // start at two; a window 500px tall or less shows whole pages, five to a
  // row. Not persisted, so every setup starts here.
  function defaultPerRow(count: number) {
    if (wizardLayout.short) return Math.min(5, count) || 1;
    if (wizardLayout.materialMode !== "side") return Math.min(2, count) || 1;
    if (count <= 4) return Math.max(1, count);
    return count > 10 ? 5 : 4;
  }
  let perRow = $state(defaultPerRow(wizard.candidates.length));
  // Beside the card the pane can be narrow: once its width is known, the
  // starting row holds no more pages than fit at MIN_TILE each (the grid has
  // 16px padding and 14px gaps).
  const MIN_TILE = 140;
  let rowFitted = false;
  $effect(() => {
    if (rowFitted || !bodyW || wizardLayout.materialMode !== "side") return;
    rowFitted = true;
    perRow = Math.max(
      1,
      Math.min(perRow, Math.floor((bodyW - 32 + 14) / (MIN_TILE + 14))),
    );
  });
  let zoom = $state(100);
  let fit = $state<"width" | "page" | null>(wizardLayout.short ? "page" : null);
  // The body's inner size and each preview's own size, for the page fit.
  let bodyW = $state(0);
  let bodyH = $state(0);
  let natW = $state<number[]>([]);
  let natH = $state<number[]>([]);
  const fitPage = $derived(
    fitPageZoom(
      bodyW,
      bodyH,
      perRow,
      natW.map((w, i) => (natH[i] ?? 0) / (w || 1)),
    ),
  );

  // The page a range selection is measured from: the last one clicked on its own.
  let anchor: number | null = null;
  // The page being dragged, and the one it is currently over.
  let dragIndex = $state<number | null>(null);
  let overIndex = $state<number | null>(null);

  // Touch: holding a page still lifts it, and it lands where the finger lets
  // go. A finger that moves before the hold completes scrolls instead. A page
  // let go where it was lifted, or held still under the mouse, is picked up:
  // the next page pressed takes it to that page's place. The press that ends
  // a hold does not also keep or drop the page.
  const HOLD_MS = 450;
  const SLOP = 10;
  let lifted = $state(false);
  let picked = $state<number | null>(null);
  let swallowClick = false;
  // A Shift+drag with the mouse: the page it started on and the one it is
  // over, the state the pages between them take, and every page's state
  // before it. Null until the drag reaches a second page.
  let sweep: {
    from: number;
    to: number | null;
    include: boolean;
    before: boolean[];
  } | null = null;
  // The page being moved by drag or pick-up, for the drop markers.
  const moving = $derived(dragIndex ?? picked);
  // Read out by screen readers when a page is picked up or moved.
  let announcement = $state("");
  const press = $derived(wizardLayout.coarse ? "Tap" : "Click");

  function pick(index: number) {
    picked = index;
    announcement = `Page ${index + 1} picked up. ${press} the page whose place it takes, or ${press.toLowerCase()} it again to leave it.`;
  }

  /** Put the picked-up page in the place of the page pressed. */
  function place(index: number) {
    if (picked === null) return;
    overIndex = null;
    if (picked === index) {
      picked = null;
      announcement = `Page ${index + 1} left in place.`;
    } else move(picked, index);
  }

  function liftToReorder(list: HTMLElement) {
    let hold: { timer: number; x: number; y: number } | null = null;
    const cancelHold = () => {
      if (hold) clearTimeout(hold.timer);
      hold = null;
    };
    const indexAt = (x: number, y: number) => {
      const li = document
        .elementFromPoint(x, y)
        ?.closest<HTMLElement>("li[data-index]");
      return li ? Number(li.dataset.index) : null;
    };
    const start = (e: TouchEvent) => {
      swallowClick = false;
      cancelHold();
      const index = indexAt(e.touches[0].clientX, e.touches[0].clientY);
      if (busy || e.touches.length !== 1 || index === null) return;
      const { clientX: x, clientY: y } = e.touches[0];
      hold = {
        x,
        y,
        timer: window.setTimeout(() => {
          hold = null;
          dragIndex = index;
          overIndex = index;
          lifted = true;
          swallowClick = true;
          navigator.vibrate?.(10);
        }, HOLD_MS),
      };
    };
    const drag = (e: TouchEvent) => {
      const t = e.touches[0];
      if (hold) {
        if (
          e.touches.length > 1 ||
          Math.hypot(t.clientX - hold.x, t.clientY - hold.y) > SLOP
        )
          cancelHold();
        return;
      }
      if (!lifted) return;
      e.preventDefault();
      overIndex = indexAt(t.clientX, t.clientY) ?? overIndex;
      // Near the pane's top or bottom edge the pane scrolls along.
      const pane = list.parentElement;
      if (!pane) return;
      const box = pane.getBoundingClientRect();
      if (t.clientY < box.top + 48) pane.scrollTop -= 12;
      else if (t.clientY > box.bottom - 48) pane.scrollTop += 12;
    };
    const drop = (e: TouchEvent) => {
      cancelHold();
      if (!lifted) return;
      if (e.type === "touchend" && dragIndex !== null && overIndex !== null) {
        if (overIndex === dragIndex) pick(dragIndex);
        else move(dragIndex, overIndex);
      }
      lifted = false;
      dragIndex = null;
      overIndex = null;
    };
    const endSweep = () => {
      if (sweep?.to != null) anchor = sweep.to;
      sweep = null;
    };
    // A mouse held still on a page picks it up; one that moves drags it. With
    // Shift, one that moves keeps or leaves out the pages it passes.
    const mouseDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      swallowClick = false;
      cancelHold();
      endSweep();
      if (e.button !== 0 || busy) return;
      const index = indexAt(e.clientX, e.clientY);
      if (index === null) return;
      if (e.shiftKey && picked === null && wizard.candidates[index].preview) {
        sweep = {
          from: index,
          to: null,
          include: !wizard.candidates[index].include,
          before: wizard.candidates.map((page) => page.include),
        };
        return;
      }
      hold = {
        x: e.clientX,
        y: e.clientY,
        timer: window.setTimeout(() => {
          hold = null;
          pick(index);
          swallowClick = true;
        }, HOLD_MS),
      };
    };
    const mouseMove = (e: PointerEvent) => {
      if (sweep && e.pointerType === "mouse") {
        const { from, include, before } = sweep;
        const to = indexAt(e.clientX, e.clientY);
        if (to === null || to === sweep.to) return;
        if (sweep.to === null && to === from) return;
        sweep.to = to;
        // The click that ends the drag on its first page changes nothing.
        swallowClick = true;
        wizard.candidates.forEach((page, i) => {
          page.include =
            page.preview && i >= Math.min(from, to) && i <= Math.max(from, to)
              ? include
              : before[i];
        });
        return;
      }
      if (
        hold &&
        e.pointerType === "mouse" &&
        Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > SLOP
      )
        cancelHold();
    };
    const mouseUp = (e: PointerEvent) => {
      if (e.pointerType === "mouse") cancelHold();
    };
    list.addEventListener("touchstart", start, { passive: true });
    list.addEventListener("touchmove", drag, { passive: false });
    list.addEventListener("touchend", drop);
    list.addEventListener("touchcancel", drop);
    list.addEventListener("pointerdown", mouseDown);
    list.addEventListener("pointermove", mouseMove);
    list.addEventListener("pointerup", mouseUp);
    list.addEventListener("pointercancel", mouseUp);
    list.addEventListener("dragstart", cancelHold);
    window.addEventListener("pointerup", endSweep);
    window.addEventListener("pointercancel", endSweep);
    return () => {
      cancelHold();
      window.removeEventListener("pointerup", endSweep);
      window.removeEventListener("pointercancel", endSweep);
      list.removeEventListener("touchstart", start);
      list.removeEventListener("touchmove", drag);
      list.removeEventListener("touchend", drop);
      list.removeEventListener("touchcancel", drop);
      list.removeEventListener("pointerdown", mouseDown);
      list.removeEventListener("pointermove", mouseMove);
      list.removeEventListener("pointerup", mouseUp);
      list.removeEventListener("pointercancel", mouseUp);
      list.removeEventListener("dragstart", cancelHold);
    };
  }

  // One object URL per preview, cached so a re-render — a reorder, a change of
  // selection — hands the same <img> the same src. They are all released together
  // when the step goes away.
  const objectUrls = new Map<Blob, string>();
  const urls = $derived(
    wizard.candidates.map((page) => {
      if (!page.preview) return "";
      let url = objectUrls.get(page.preview);
      if (!url) {
        url = URL.createObjectURL(page.preview);
        objectUrls.set(page.preview, url);
      }
      return url;
    }),
  );
  onDestroy(() => {
    for (const url of objectUrls.values()) URL.revokeObjectURL(url);
    objectUrls.clear();
  });

  const chosen = $derived(wizard.candidates.filter((page) => page.include));
  // The number each kept page is committed under, so the numbering shown is the
  // one the campaign will have. A page left out has none.
  const numbers = $derived.by(() => {
    let n = 0;
    return wizard.candidates.map((page) => (page.include ? ++n : 0));
  });

  const allKept = $derived(chosen.length === wizard.candidates.length);
  // A campaign needs page images to work from.
  const noMaterial = $derived(!chosen.length);

  // Only an attempt that stopped part way is a retry.
  const continueLabel = $derived(
    busy ? "Working…" : failed ? "Try again" : "Continue",
  );

  // The material toolbar names what the pages came from.
  const pageFiles = $derived(
    wizard.files.filter((f) => classifyUpload(f) !== "encoding"),
  );
  const sourceName = $derived(
    pageFiles.length === 1
      ? pageFiles[0].name
      : pageFiles.length
        ? `${pageFiles.length} files`
        : wizard.iiifManifestUrl.trim() || "",
  );

  /**
   * Keep or leave out a page. Holding shift extends from the page last clicked
   * on its own, so a run of pages in a long source is chosen in two clicks.
   */
  function toggle(index: number, extend: boolean) {
    const include = !wizard.candidates[index].include;
    const from = extend && anchor !== null ? Math.min(anchor, index) : index;
    const to = extend && anchor !== null ? Math.max(anchor, index) : index;
    for (let i = from; i <= to; i++)
      if (wizard.candidates[i].preview) wizard.candidates[i].include = include;
    anchor = index;
  }

  function setAll(include: boolean) {
    for (const page of wizard.candidates)
      page.include = include && page.preview !== null;
    anchor = null;
  }

  // The pages whose source did not deliver a preview. They cannot be kept
  // until a new attempt loads them. A page that loads is kept, so Continue
  // waits for the attempts under way.
  const unloaded = $derived(wizard.candidates.filter((page) => !page.preview));
  let retrying = $state<string[]>([]);

  async function retry(page: PageChoice) {
    if (page.source.kind !== "iiif" || retrying.includes(page.id)) return;
    retrying = [...retrying, page.id];
    try {
      page.preview = await fetchCanvasPreview(page.source.canvas, {
        brokerUrl: provider.brokerUrl,
      });
      page.failure = undefined;
      page.include = true;
    } catch (err) {
      page.failure = (err as Error).message;
    } finally {
      retrying = retrying.filter((id) => id !== page.id);
    }
  }

  /** Move a page to another position, taking the rest along. */
  function move(from: number, to: number) {
    if (from === to || to < 0 || to >= wizard.candidates.length) return;
    const pages = [...wizard.candidates];
    const [page] = pages.splice(from, 1);
    pages.splice(to, 0, page);
    wizard.candidates = pages;
    anchor = null;
    picked = null;
    announcement = `Page ${from + 1} moved to page ${to + 1} of ${pages.length}.`;
  }

  async function prepareAndContinue() {
    error = null;
    const user = auth.user;
    if (!user) {
      error = "You are logged out. Log in with GitHub to continue.";
      return;
    }

    busy = true;
    failed = false;
    log.clear();
    // The pages belong to this setup; another one opened meanwhile is left alone.
    const setup = currentSetup();
    try {
      // The chosen pages are fetched and rendered at committing size here; the
      // final step commits them to the repository it creates.
      const pages = chosen.map(({ include, ...page }) => page);
      const images = pages.length
        ? await resolvePages(
            pages,
            ({ step, detail }) => {
              if (step) log.step(step);
              if (detail) log.detail(detail);
            },
            { brokerUrl: provider.brokerUrl },
          )
        : [];
      if (setup !== currentSetup()) {
        busy = false;
        return;
      }
      // Only a run that had pages to choose from replaces what the step already
      // produced. A continued setup, whose files cannot be picked again, keeps
      // the images it already holds.
      if (wizard.candidates.length) {
        // Regions marked on the pieces stay on their pages.
        const ids = pages.map((page) => page.id);
        wizard.pieces = followPages(wizard.pieces, wizard.imageCandidates, ids);
        wizard.images = images;
        wizard.imageCandidates = ids;
        wizard.imagesUpload = wizard.uploadKey;
        log.step("Keeping the pages in this browser", { timed: false });
        await keepDraftImages(user.login, wizard.handle);
        if (setup !== currentSetup()) {
          busy = false;
          return;
        }
      }
      saveDraft(user.login, draftSnapshot());

      log.done();
      busy = false;
      nextStep();
    } catch (err) {
      console.error("Pages step failed:", (err as Error).message);
      error = `Could not read the pages: ${(err as Error).message}`;
      log.fail();
      failed = true;
      busy = false;
    }
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === "Escape" && picked !== null) place(picked);
  }}
/>

{#snippet material()}
  <div class="material-card">
    <ViewerToolbar>
      {#if sourceName}
        <span class="toolbar-name">{sourceName}</span>
      {/if}
      <!-- Where the pages take the card's body, there is no other place for
           the two buttons. -->
      {#if wizardLayout.materialMode === "switch"}
        <span class="tbtn-pair">
          <button
            type="button"
            class="tbtn tbtn-icon"
            class:on={allKept}
            aria-pressed={allKept}
            aria-label="Keep all"
            title="Keep all"
            onclick={() => setAll(true)}
            disabled={busy}
          >
            <Icon name="pages" size={16} />
          </button>
          <button
            type="button"
            class="tbtn tbtn-icon"
            class:on={chosen.length === 0}
            aria-pressed={chosen.length === 0}
            aria-label="Keep none"
            title="Keep none"
            onclick={() => setAll(false)}
            disabled={busy}
          >
            <Icon name="page-none" size={16} />
          </button>
        </span>
      {/if}
      {#snippet end()}
        <PagesPerRow bind:value={perRow} />
        <ZoomLevel bind:value={zoom} bind:fit {fitPage} />
      {/snippet}
    </ViewerToolbar>
    <div
      class="material-body"
      bind:clientWidth={bodyW}
      bind:clientHeight={bodyH}
      {@attach zoomGestures({
        get: () => zoom,
        set: (z) => {
          zoom = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)));
          fit = null;
        },
        follow: true,
        onpinchend: () => (fit = nearFit(zoom, fitPage)),
      })}
    >
      <ol
        class="material-grid"
        style="--per-row: {perRow}; width: {zoom}%"
        {@attach liftToReorder}
      >
        {#each wizard.candidates as page, i (page.id)}
          <li
            data-index={i}
            class:out={!page.include}
            class:lifted={(lifted && dragIndex === i) || picked === i}
            class:dragging={!lifted && dragIndex === i}
            class:drop-before={moving !== null && overIndex === i && moving > i}
            class:drop-after={moving !== null && overIndex === i && moving < i}
            onpointerenter={() => {
              if (picked !== null) overIndex = i;
            }}
            onpointerleave={() => {
              if (picked !== null && overIndex === i) overIndex = null;
            }}
            ondragover={(e) => {
              if (dragIndex === null) return;
              // Accepting the drag is what makes this position a drop target.
              e.preventDefault();
              if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
              overIndex = i;
            }}
            ondragleave={() => {
              if (overIndex === i) overIndex = null;
            }}
            ondrop={(e) => {
              e.preventDefault();
              if (dragIndex !== null) move(dragIndex, i);
              dragIndex = null;
              overIndex = null;
            }}
          >
            {#if !page.preview}
              <div class="thumb unloaded">
                <span>Not loaded</span>
                <button
                  type="button"
                  class="btn btn-small"
                  title={page.failure}
                  onclick={() => retry(page)}
                  disabled={busy || retrying.includes(page.id)}
                >
                  {retrying.includes(page.id) ? "Working…" : "Try again"}
                </button>
              </div>
            {:else}
              <button
                type="button"
                class="thumb"
                aria-pressed={page.include}
                disabled={busy}
                title={wizardLayout.coarse ? undefined : page.label}
                draggable={!busy && !wizardLayout.coarse}
                onclick={(e) => {
                  if (swallowClick) swallowClick = false;
                  else if (picked !== null) place(i);
                  else toggle(i, e.shiftKey);
                }}
                oncontextmenu={(e) => wizardLayout.coarse && e.preventDefault()}
                onkeydown={(e) => {
                  if (!e.altKey) return;
                  const by =
                    e.key === "ArrowLeft" || e.key === "ArrowUp"
                      ? -1
                      : e.key === "ArrowRight" || e.key === "ArrowDown"
                        ? 1
                        : 0;
                  if (!by) return;
                  e.preventDefault();
                  move(i, i + by);
                }}
                ondragstart={(e) => {
                  // A drag with Shift selects pages.
                  if (e.shiftKey) {
                    e.preventDefault();
                    return;
                  }
                  dragIndex = i;
                  // Firefox starts a drag only once the transfer carries data.
                  e.dataTransfer?.setData("text/plain", String(i));
                  if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
                }}
                ondragend={() => {
                  dragIndex = null;
                  overIndex = null;
                }}
              >
                <!-- An image is draggable in its own right, which would drag the
                 picture instead of the page. -->
                <img
                  src={urls[i]}
                  alt={page.label}
                  draggable="false"
                  bind:naturalWidth={natW[i]}
                  bind:naturalHeight={natH[i]}
                />
                <span class="mark" aria-hidden="true">
                  {page.include ? numbers[i] : "—"}
                </span>
                {#if !page.include}
                  <span class="left-out" aria-hidden="true"
                    ><span>left out</span></span
                  >
                {/if}
              </button>
            {/if}
            <span class="page-caption">Page {i + 1} · Facsimile</span>
          </li>
        {/each}
      </ol>
    </div>
    <span class="vh" role="status">{announcement}</span>
  </div>
{/snippet}

{#snippet hints()}
  <ul class="how">
    {#if wizardLayout.coarse}
      <li>Tap a page to keep or leave it out</li>
      <li>Hold a page, then drag it or tap where it goes</li>
    {:else}
      <li>Click a page to keep or leave it out</li>
      <li>Shift-click or Shift-drag to do so for several in a row</li>
      <li>
        Drag a page to move it, hold it and click where it goes, or press Alt
        and an arrow key
      </li>
    {/if}
  </ul>
{/snippet}

<!-- The count as one line over its bar, under the heading when the pages take
     the card's body. -->
{#snippet minibar()}
  <div class="minibar">
    <ProgressBar
      done={chosen.length}
      total={wizard.candidates.length}
      label={keptLabel}
    />
  </div>
{/snippet}
{#snippet keptLabel()}
  <span class="minibar-count"
    ><b>{chosen.length}</b> of {wizard.candidates.length} kept</span
  >
{/snippet}

<WizardCard
  step="pages"
  heading="Choose the pages"
  intro="Keep the pages to encode, in reading order."
  status={wizardLayout.short
    ? `${chosen.length} of ${wizard.candidates.length} kept`
    : "choosing the pages"}
  onBack={previousStep}
  backDisabled={busy}
  onNext={prepareAndContinue}
  nextDisabled={busy || noMaterial || retrying.length > 0}
  nextReason={busy
    ? undefined
    : retrying.length
      ? "Wait until the pages being tried again are loaded."
      : noMaterial
        ? "Keep at least one page."
        : undefined}
  nextLabel={continueLabel}
  material={wizard.candidates.length ? material : undefined}
  info={hints}
  compactHead={minibar}
>
  <div class="count-row">
    <span class="count">{chosen.length}</span>
    <span class="count-of">of {wizard.candidates.length} pages kept</span>
    <span class="keep">
      <button
        type="button"
        class="btn btn-small"
        onclick={() => setAll(true)}
        disabled={busy || allKept}>Keep all</button
      >
      <button
        type="button"
        class="btn btn-small"
        onclick={() => setAll(false)}
        disabled={busy || !chosen.length}>Keep none</button
      >
    </span>
  </div>
  <div class="keptbar">
    <ProgressBar
      done={chosen.length}
      total={wizard.candidates.length}
      label={null}
    />
  </div>
  {@render hints()}
  {#if unloaded.length}
    <Notice
      tone="err"
      surface="inline"
      title={unloaded.length === 1
        ? "The source did not deliver 1 page"
        : `The source did not deliver ${unloaded.length} pages`}
      detail="A page without an image cannot be kept."
      action={{
        label: "Try again",
        run: () => unloaded.forEach(retry),
        disabled: busy || retrying.length > 0,
      }}
    />
  {/if}

  {#snippet pinned()}
    {#if error}
      <Notice tone="err" {...splitMessage(error)} />
    {/if}
    <ProgressSteps {log} />
  {/snippet}
</WizardCard>

<style>
  .count-row {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin-top: 22px;
  }
  .count {
    font-size: 34px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .count-of {
    font-size: 14px;
    color: var(--ink-faint);
  }
  .keep {
    align-self: center;
    display: flex;
    gap: 6px;
    margin-left: auto;
  }
  .keptbar,
  .minibar {
    margin-top: 10px;
  }
  /* A window 500px tall or less shows the count in the step rail beside the
     card, so the pages get this row too. */
  @media (max-height: 500px) and (min-width: 640px) {
    .minibar {
      display: none;
    }
  }
  .minibar-count {
    font-size: 13px;
    color: var(--ink-soft);
    white-space: nowrap;
  }
  .minibar-count b {
    font-weight: 600;
    color: var(--ink);
  }
  .how {
    list-style: none;
    margin: 22px 0 0;
    padding: 0;
    display: grid;
    gap: 9px;
    font-size: 12.5px;
    color: var(--ink-soft);
  }

  /* ---- Page tiles in the material pane ---- */
  ol.material-grid {
    list-style: none;
    margin-block: 0;
  }
  li {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
  }
  /* A page held by a finger, following it until it is let go, or picked up
     and waiting for its place. */
  li.lifted .thumb {
    outline: 3px solid var(--accent);
    outline-offset: 1px;
    transform: scale(1.04);
    box-shadow: var(--shadow);
  }
  li.dragging {
    opacity: 0.4;
  }
  /* Where the dragged page lands: before or after the page it is over. */
  li.drop-before::before,
  li.drop-after::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    width: 3px;
    background: var(--accent);
    border-radius: 2px;
    z-index: 1;
  }
  li.drop-before::before {
    left: -8px;
  }
  li.drop-after::after {
    right: -8px;
  }
  .thumb {
    position: relative;
    display: block;
    width: 100%;
    padding: 0;
    background: var(--facsimile-paper);
    border: 1px solid var(--accent-line);
    border-radius: 6px;
    box-shadow: var(--shadow-sm);
    overflow: hidden;
    cursor: pointer;
    /* Safari drags an element from a form control only when told to. */
    -webkit-user-drag: element;
    /* A held page lifts for reordering instead of opening the image menu or
       selecting text. */
    -webkit-touch-callout: none;
    user-select: none;
  }
  /* A page without a preview: the tile at a page's proportions. */
  .thumb.unloaded {
    aspect-ratio: 0.73;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    cursor: default;
    font-size: 12px;
    color: var(--ink-faint);
    border-color: var(--line);
  }
  li.out .thumb {
    border-color: var(--line);
    opacity: 0.8;
  }
  li.out img {
    opacity: 0.55;
  }
  .thumb img {
    display: block;
    width: 100%;
    /* The preview takes its tile's width, so the zoom level sets how large a
       page is shown; the proportions of a page hold it to a fixed height. */
    aspect-ratio: 0.73;
    object-fit: contain;
  }
  .mark {
    position: absolute;
    top: 8px;
    left: 8px;
    box-sizing: border-box;
    min-width: 20px;
    height: 20px;
    padding: 0 5px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: #fff;
    background: var(--accent-btn);
    border-radius: 10px;
  }
  li.out .mark {
    color: var(--ink-faint);
    background: var(--line);
  }
  /* Diagonal stripes and a pill over a page that is left out. */
  .left-out {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: repeating-linear-gradient(
      45deg,
      rgba(121, 128, 154, 0.08) 0 8px,
      transparent 8px 16px
    );
  }
  .left-out span {
    font-size: 11px;
    font-weight: 600;
    color: var(--ink-faint);
    background: var(--card);
    border: 1px solid var(--line-strong);
    border-radius: 999px;
    line-height: 1;
    padding: 4px 10px;
  }
</style>
