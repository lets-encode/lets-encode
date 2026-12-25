<!--
  The score viewer (ScorePreview) for a score in a campaign repository: reads
  the file at `fragment`, or takes the score's text from the caller, resolves
  the addresses of its page images, and hands both to the viewer.
-->
<script lang="ts">
  import { untrack, type ComponentProps } from "svelte";
  import { readForge } from "$lib/command-runner.svelte.ts";
  import type { UnitScore } from "$lib/editor-units.ts";
  import {
    keptImageUrls,
    resolveFacsimileImageUrls,
  } from "$lib/facsimile-images.ts";
  import { parseFacsimileMei } from "$lib/mei-facsimile.ts";
  import ScorePreview from "./ScorePreview.svelte";

  let {
    owner,
    repo,
    fragment,
    mei = null,
    revision = "",
    startPage = 0,
    ...rest
  }: Omit<
    ComponentProps<typeof ScorePreview>,
    "score" | "loadError" | "renewPages"
  > & {
    owner: string;
    repo: string;
    /** Repo path of the score to show; changing it loads the other score. */
    fragment: string;
    /**
     * The score's text, shown in place of the file at `fragment`; the
     * facsimile images are still resolved relative to `fragment`.
     */
    mei?: string | null;
    /** The version of the score shown: another one reads the file again. */
    revision?: string;
  } = $props();

  let score = $state.raw<UnitScore | null>(null);
  let loadError = $state<string | null>(null);
  // The start page of the load in front, as it was when the load began.
  let from = $state(0);
  // Each load's number; a load finishing after a later one started is dropped.
  let loads = 0;
  const imageUrls = keptImageUrls();

  async function load(
    path: string,
    text: string | null,
    version: string,
    page: number,
  ) {
    const f = readForge();
    const n = ++loads;
    // Another version of the score already shown replaces it once it is ready.
    if (score?.name !== path) {
      score = null;
      loadError = null;
      from = page;
    }
    try {
      const document = text ?? (await f.getRepoFile(owner, repo, path));
      if (document == null) throw new Error(`Could not read ${path}.`);
      const images = parseFacsimileMei(document).pages.map((p) => p.image);
      const pages = await imageUrls.get(
        JSON.stringify([owner, repo, path, version, images]),
        () => resolveFacsimileImageUrls(f, owner, repo, path, images),
      );
      // Drawing blocks the page: what the change did beside the score is
      // painted first.
      if (score && !window.document.hidden)
        await new Promise((done) =>
          requestAnimationFrame(() => setTimeout(done)),
        );
      if (n === loads) {
        loadError = null;
        score = { name: path, document, pages };
      }
    } catch (e) {
      if (n === loads) {
        score = null;
        loadError = (e as Error).message;
      }
    }
  }

  $effect(() => {
    const path = fragment;
    const text = mei;
    const version = revision;
    untrack(() => load(path, text, version, startPage));
  });

  // New addresses for page images that failed to load, for the score as shown
  // and for its next drawing.
  async function renewPages(): Promise<string[] | null> {
    const shown = score;
    const urls = await imageUrls.renew();
    if (urls && shown) shown.pages = urls;
    return urls;
  }

  let preview = $state<ReturnType<typeof ScorePreview>>();

  export function pageOfMeasure(
    ...args: Parameters<ReturnType<typeof ScorePreview>["pageOfMeasure"]>
  ) {
    return preview?.pageOfMeasure(...args) ?? -1;
  }
  export function showPage(page: number) {
    preview?.showPage(page);
  }
  export function currentPage(): number {
    return preview?.currentPage() ?? 0;
  }
  export function canStepMeasure(dir: 1 | -1): boolean {
    return preview?.canStepMeasure(dir) ?? false;
  }
  export function stepMeasure(dir: 1 | -1) {
    preview?.stepMeasure(dir);
  }
  export function clearSelection() {
    preview?.clearSelection();
  }
  export function setZones(on: boolean) {
    preview?.setZones(on);
  }
</script>

<ScorePreview
  bind:this={preview}
  {score}
  {loadError}
  startPage={from}
  {renewPages}
  {...rest}
/>
