// Finishing a campaign setup: the wizard's last step runs this from its
// button. The pages are measured first — the measure detector for the
// measure-detection preparation, the page sizes alone for OMR — then the
// campaign repository is created, every piece's score, the configuration and
// the tracking tables are built from the wizard store and committed with the
// page images in one commit, the campaign's name is registered and the listing
// topic stamped. Progress is reported through a ProgressLog
// and the busy/error state here, which the step's card renders.

import { goto } from "$app/navigation";
import { auth, forge } from "./auth.svelte.ts";
import { provider, automation, measureDetectorUrl } from "./forge/config.ts";
import { registerCampaign } from "./campaign-resolve.ts";
import { blobToBase64, imageSize } from "./prepare-images.ts";
import { ensureCampaignRepo } from "./campaign-repo.ts";
import { LICENSES, licenseById } from "./licenses.ts";
import type { ProgressUpdate } from "./run-watch.ts";
import { startDetection, type DetectionSession } from "./measure-detection.ts";
import {
  buildCampaignConfig,
  configToYaml,
  buildTaskCsv,
  buildStateCsv,
  buildLockCsv,
  buildHistoryCsv,
  buildCommentCsv,
  buildCampaignReadme,
  piecePath,
  uploadPath,
  usesOmr,
  type PieceSurfaces,
} from "./campaign-init.ts";
import { buildPieceHead } from "./source-metadata.ts";
import {
  buildBlankScoreMei,
  buildFacsimileMei,
  initialFacsimileModel,
  relinkFacsimileImages,
  replaceMeiHead,
} from "./mei-facsimile.ts";
import { tidyMei } from "./mei-format.ts";
import { campaignPieces, partitionPages, type DetectedPage } from "./pieces.ts";
import {
  wizard,
  clearFinishedSetup,
  currentSetup,
  draftSnapshot,
  saveDraft,
  COPYRIGHT_ACKNOWLEDGEMENT,
} from "./wizard.svelte.ts";
import { discardDraft } from "./wizard-draft.ts";
import { ProgressLog } from "./progress-log.svelte.ts";
import type { FileChange } from "./forge/types.ts";
import {
  COMMENT_PATH,
  CONFIG_PATH,
  HISTORY_PATH,
  LOCK_PATH,
  STATE_PATH,
  TASK_PATH,
  pieceIdLabel,
} from "./campaign-tables.ts";

/**
 * What finishing does, in one line, for the step that offers it: the public
 * repository it creates and where the campaign will be reached.
 */
export function finishSummary(owner: string): string {
  const name = wizard.handle.trim();
  const pieces = campaignPieces(wizard.pieces).length;
  const pages = wizard.images.length;
  const content = [
    `${pieces} piece${pieces === 1 ? "" : "s"}`,
    ...(pages ? [`${pages} page${pages === 1 ? "" : "s"}`] : []),
  ].join(" and ");
  const licence = licenseById(wizard.license).name.split(" — ")[0];
  return `Creates the public repository ${owner}/${name} with ${content} under ${licence}, and publishes the campaign at ${location.host}/${name}.`;
}

/** The template's text of a selectable licence, named by its SPDX id. */
const licenseTextPath = (id: string): string => `licenses/${id}.txt`;

/** Files the campaign template carries for its own repository, removed from a campaign at init. */
const TEMPLATE_ONLY_PATHS = [
  "CHANGELOG.md",
  "config.example.yaml",
  ...LICENSES.map((license) => licenseTextPath(license.id)),
];

export class CampaignFinisher {
  busy = $state(false);
  error = $state<string | null>(null);
  readonly log = new ProgressLog();
  // Detection is the slow, failure-prone half of finishing. Its result is
  // kept so a retry after a commit failure does not re-run the detector.
  private detected: DetectedPage[] | null = null;
  private detection: DetectionSession | null = null;

  /** Stop a detection under way, for the step being left. */
  cancel(): void {
    this.detection?.cancel();
  }

  /** Forget a kept detection result, for when the preparation changed. */
  reset(): void {
    this.detected = null;
  }

  /**
   * Every page with its size and, for the measure-detection preparation, its
   * detected measure boxes. One result per page image, not per piece: two
   * pieces sharing a page share its measures. A page the detector fails on is
   * tried once more; a second failure stops the finish before anything is
   * created. With OMR the measures are found later, in each piece's layout
   * task, so only the sizes are read.
   */
  private async measurePages(): Promise<DetectedPage[]> {
    const pagesOut: DetectedPage[] = [];
    const name = (i: number) =>
      wizard.images[i].path.split("/").pop() ?? `${i + 1}.jpg`;
    if (usesOmr(wizard.preparation)) {
      this.log.step("Reading the page sizes", { timed: false });
      for (const [i, image] of wizard.images.entries()) {
        const { width, height } = await imageSize(image.blob);
        pagesOut.push({ image: `../img/${name(i)}`, width, height, boxes: [] });
      }
      return pagesOut;
    }
    this.detection = startDetection(wizard.images, measureDetectorUrl);
    for (const i of wizard.images.keys()) {
      this.log.step(
        `Detecting measures on page ${i + 1} of ${wizard.images.length}`,
      );
      this.log.detail(name(i));
      let result = await this.detection.page(i);
      if (result.detectorFailed) {
        this.log.detail(
          `${name(i)}: the measure detector failed, trying again`,
        );
        result = await this.detection.page(i);
      }
      if (result.detectorFailed)
        throw new Error(
          `the measure detector failed on page ${i + 1} (${name(i)}). Try again in a few minutes`,
        );
      const { width, height, boxes, tookMs } = result;
      this.log.detail(
        boxes.length
          ? `${name(i)}: ${boxes.length} measure(s) found`
          : `${name(i)}: no measures found`,
      );
      // Detection runs two pages at a time, so how long this await took says
      // nothing; the job reports its own duration.
      this.log.done(tookMs);
      // graphic @target is resolved relative to the score file, which sits in
      // the piece's own directory (sources/<piece>/score.mei); the images are
      // shared by every piece and committed at sources/img/.
      pagesOut.push({ image: `../img/${name(i)}`, width, height, boxes });
    }
    this.detection = null;
    return pagesOut;
  }

  /** Measure, create, build, commit, register and list the campaign; then open it. */
  async run(): Promise<void> {
    this.error = null;
    const user = auth.user;
    const f = forge();
    let claim = wizard.claim;
    if (this.busy) return;
    if (!user || !f) {
      this.error =
        "You are no longer logged in. Log in with GitHub again to finish the campaign.";
      return;
    }
    if (!claim) {
      // The name is reserved by the first step and registered here; without it
      // the campaign would have nowhere to live.
      this.error =
        "This campaign has no name reserved. Go back to the first step and continue from there.";
      return;
    }

    this.busy = true;
    this.log.clear();
    // The run reads this setup from the wizard as it goes; once another setup
    // is opened it stops before reading the other one's entries.
    const setup = currentSetup();
    const sameSetup = () => {
      if (setup !== currentSetup())
        throw new Error(
          "another setup was opened while this one was being finished",
        );
    };
    const logRepo = ({ step, detail }: ProgressUpdate) => {
      if (step) this.log.step(step);
      if (detail) this.log.detail(detail);
    };
    try {
      // A campaign whose config.yaml is committed already has its tables and
      // scores, and volunteers may be working in it; a retry after a failed
      // registration or topic goes straight to those steps.
      const committed =
        wizard.repo !== null &&
        (await f.getRepoFile(
          wizard.repo.owner,
          wizard.repo.name,
          CONFIG_PATH,
        )) != null;
      // The pages are measured before the repository exists, so a detection
      // that fails leaves nothing behind.
      if (!committed && !this.detected)
        this.detected = await this.measurePages();
      sameSetup();
      const repo = await ensureCampaignRepo(f, user.login, logRepo);
      // Creating the repository may have renewed the reservation.
      sameSetup();
      claim = wizard.claim ?? claim;
      if (!committed) {
        // The commit goes on this head only: the same setup finished from
        // another tab in the meantime refuses it instead of being replaced.
        const { sha: base } = await f.getRepoHead(repo.owner, repo.name);
        const detected = this.detected ?? [];

        // Every piece is published under the campaign's licence, so it is stated
        // in each piece's header as well as in the config.
        const license = wizard.license;
        // The chosen licence's text replaces the template's own LICENSE.
        const licenseText = await f.getRepoFile(
          repo.owner,
          repo.name,
          licenseTextPath(license),
        );
        if (licenseText == null)
          throw new Error(
            `The campaign template has no text for the licence ${license} (${licenseTextPath(license)}).`,
          );
        const pieces = campaignPieces(wizard.pieces);
        const split = partitionPages(pieces, detected);
        // The committed pages, as an uploaded encoding's facsimile is relinked to
        // them: every one was measured at its committed size.
        const images = detected.map((page) => ({
          target: page.image,
          width: page.width,
          height: page.height,
        }));
        const surfaces: PieceSurfaces = {};
        const scores: FileChange[] = [];

        pieces.forEach((piece, i) => {
          const name = piece.meta.title.trim() || pieceIdLabel(piece.id);
          // Building a score is a string operation: it reports what it did, not
          // how long it took.
          this.log.step(
            `Building the score for ${name} (${i + 1} of ${pieces.length})`,
            {
              timed: false,
            },
          );
          const head = buildPieceHead(
            {
              title: piece.meta.title,
              composer: piece.meta.composer,
              editor: piece.meta.editor,
              lyricist: piece.meta.lyricist,
              instrumentation: piece.meta.instrumentation,
              compositionDate: piece.meta.compositionDate,
              contributors: piece.meta.contributors,
              note: piece.meta.note,
              license,
            },
            wizard.source,
            { creator: user.login },
          );
          if (piece.kind === "encoded") {
            const encoding = wizard.encodings.find(
              (e) => e.name === piece.encodingName,
            );
            if (!encoding)
              throw new Error(
                `The encoding for ${piece.id} is no longer available.`,
              );
            this.log.detail(`from the encoding ${encoding.name}`);
            // An uploaded encoding's facsimile references the files and pixel
            // sizes it was authored against, so it is pointed at the pages this
            // campaign committed: surface n to page n, coordinates scaled with it.
            const relinked = relinkFacsimileImages(encoding.mei, images);
            scores.push({
              path: piecePath(piece.id),
              content: tidyMei(replaceMeiHead(relinked, head)),
            });
            return;
          }
          if (piece.kind === "physical-only") {
            // A blank score to transcribe the physical source into. A known page
            // count writes one page-break marker per page, matching the per-page
            // tasks planTasks derives from config; no measure-correction pre-task
            // exists, since there is no facsimile to correct measures on.
            const count = piece.pages ?? 0;
            this.log.detail(
              count > 0
                ? `blank score, ${count} page(s) from the physical source`
                : "blank score, transcribed from the physical source",
            );
            scores.push({
              path: piecePath(piece.id),
              content: tidyMei(buildBlankScoreMei(head, count)),
            });
            return;
          }
          // Stage A: facsimile and labelled zones only. The measure body is
          // generated once this piece's measure-correction pre-task validates.
          // An OMR piece has no zones yet: its layout task finds them, so its
          // page tasks are planned from the pages it covers.
          const model = initialFacsimileModel(split[i].pages);
          this.log.detail(
            usesOmr(wizard.preparation)
              ? `${split[i].pages.length} page(s); staves and measures are found in the measure correction task`
              : `${split[i].pages.length} page(s), ${split[i].measuredSurfaces.length} with measures`,
          );
          scores.push({
            path: piecePath(piece.id),
            content: tidyMei(buildFacsimileMei({ ...model, headXml: head })),
          });
          // The encoding the piece starts from is kept as uploaded; its
          // measures are aligned with the corrected ones later.
          if (piece.encodingName) {
            const encoding = wizard.encodings.find(
              (e) => e.name === piece.encodingName,
            );
            if (!encoding)
              throw new Error(
                `The encoding for ${piece.id} is no longer available.`,
              );
            this.log.detail(`starts from the encoding ${encoding.name}`);
            scores.push({ path: uploadPath(piece.id), content: encoding.mei });
          }
          if (!usesOmr(wizard.preparation))
            surfaces[piece.id] = split[i].measuredSurfaces;
        });

        const config = buildCampaignConfig(
          {
            name: wizard.handle.trim(),
            title: wizard.title.trim(),
            description: wizard.description.trim(),
            license,
            division: wizard.division,
            required_validations: wizard.reviews,
            pass_threshold: wizard.reviews,
            allow_self_validation: wizard.selfReview,
            sourceKind: wizard.images.length
              ? "facsimile"
              : wizard.encodings.length
                ? "mei-template"
                : "physical-only",
            sourceHeader: {
              title: wizard.source.title,
              composer: wizard.source.composer,
              publisher: wizard.source.publisher,
              date: wizard.source.date,
            },
            images: wizard.images.map((image) => image.path),
            rightsAcknowledged: wizard.copyrightAccepted
              ? COPYRIGHT_ACKNOWLEDGEMENT.version
              : "",
            pieces: pieces.map((piece) => ({
              id: piece.id,
              kind: piece.kind,
              path: piecePath(piece.id),
              ...(piece.kind === "physical-only" && piece.pages
                ? { pages: piece.pages }
                : {}),
              ...(piece.kind === "facsimile"
                ? { preparation: wizard.preparation }
                : {}),
              ...(piece.kind === "facsimile" && piece.encodingName
                ? { encoding: uploadPath(piece.id) }
                : {}),
              zones: piece.zones.map((zone) => ({
                // config records the source's page numbers, 1-based.
                surface: zone.surface + 1,
                ulx: Math.round(zone.ulx),
                uly: Math.round(zone.uly),
                lrx: Math.round(zone.lrx),
                lry: Math.round(zone.lry),
              })),
              header: {
                title: piece.meta.title,
                composer: piece.meta.composer,
              },
            })),
          },
          String(user.id),
          automation,
          repo.id,
        );

        const files: FileChange[] = [
          { path: CONFIG_PATH, content: configToYaml(config) },
          ...scores,
          {
            path: TASK_PATH,
            content: buildTaskCsv(config, surfaces),
          },
          {
            path: STATE_PATH,
            content: buildStateCsv(config, surfaces),
          },
          { path: LOCK_PATH, content: buildLockCsv() },
          { path: HISTORY_PATH, content: buildHistoryCsv() },
          { path: COMMENT_PATH, content: buildCommentCsv() },
          { path: "LICENSE", content: licenseText },
          {
            path: "README.md",
            content: buildCampaignReadme(
              config,
              `${location.origin}/`,
              `${location.origin}/${claim.name}`,
            ),
          },
        ];
        for (const [i, image] of wizard.images.entries()) {
          this.log.detail(`encoding page ${i + 1} of ${wizard.images.length}`);
          files.push({
            path: image.path,
            contentBase64: await blobToBase64(image.blob),
          });
        }
        sameSetup();
        this.log.step(`Committing the campaign (${files.length} file(s))`);
        try {
          await f.commitFiles(
            repo.owner,
            repo.name,
            files,
            "Initialise campaign",
            {
              baseSha: base,
              deletePaths: TEMPLATE_ONLY_PATHS,
              onUpload: (done, total) =>
                this.log.detail(`uploading ${done} of ${total}`),
            },
          );
        } catch (e) {
          if (
            !/\(422 PATCH /.test((e as Error).message) ||
            (await f.getRepoFile(repo.owner, repo.name, CONFIG_PATH)) == null
          )
            throw e;
          this.log.step("The campaign was committed from another tab");
        }
      }

      // There is a campaign now, so the name it was reserved under becomes its
      // address. This is the reservation being cashed in, not a race: the name
      // has been held since the first step. It can only fail if the reservation
      // ran out and somebody else took the name in the meantime — in which case
      // the setup stays resumable rather than being marked finished.
      this.log.step(`Registering the campaign name “${claim.name}”`);
      const registration = await registerCampaign(
        claim.name,
        repo.id,
        provider.id,
        claim.token,
      );
      if (registration !== "ok") {
        this.error =
          registration === "conflict"
            ? `The reservation of “${claim.name}” ran out and the name went to another campaign. Everything was committed to ${repo.full_name}, but it cannot be reached under that name.`
            : registration === "renamed"
              ? `Everything was committed to ${repo.full_name}, but the repository has since been renamed on GitHub. Rename it back to “${claim.name}”, then try again.`
              : registration === "repo_taken"
                ? `Everything was committed to ${repo.full_name}, but that repository is already registered under another campaign name.`
                : `Everything was committed to ${repo.full_name}, but the name “${claim.name}” could not be registered${typeof registration === "object" && registration.error ? ` (${registration.error})` : ""}, so the campaign has no address yet. Try again.`;
        this.busy = false;
        this.log.fail();
        return;
      }
      // The campaign is reachable under its name from here on; the setup can
      // only be finished, not discarded.
      if (setup === currentSetup()) {
        wizard.claim = { ...claim, registered: true };
        saveDraft(user.login, draftSnapshot());
      }

      // The topic is what puts a campaign in the listing, so a campaign missing it
      // is not finished and the setup stays open. Retrying runs this step again,
      // which the registration tolerates; the commit is skipped once it exists.
      this.log.step("Adding it to the list of campaigns");
      try {
        await f.setRepoTopics(repo.owner, repo.name, [provider.repoTopic]);
      } catch (err) {
        console.error(
          "Could not tag the campaign with its topic:",
          (err as Error).message,
        );
        this.error =
          `Everything was committed to ${repo.full_name} and “${claim.name}” is registered, so ` +
          `the campaign already works at /${claim.name}. It is not in the list of ` +
          `campaigns yet, so the setup stays open — retry to add it: ${(err as Error).message}`;
        this.busy = false;
        this.log.fail();
        return;
      }

      // The campaign is committed, reachable and listed, so the setup is done: it
      // is cleared once the campaign has opened, since emptying the wizard while
      // the step is still on screen would show the first step again.
      this.log.done();
      // Finished after another setup was opened: only this one's draft goes.
      if (setup !== currentSetup()) {
        discardDraft(user.login, claim.name);
        this.busy = false;
        return;
      }
      // A failed client-side navigation must not report the finished
      // campaign as failed: the page is loaded afresh instead.
      await goto(`/${repo.name}`).catch(() => location.assign(`/${repo.name}`));
      clearFinishedSetup(user.login);
    } catch (err) {
      console.error("Finishing the campaign failed:", (err as Error).message);
      this.error = `Could not finish the campaign: ${(err as Error).message}`;
      this.busy = false;
      this.log.fail();
    }
  }
}
