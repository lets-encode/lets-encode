// Finishing a campaign setup: the wizard's last step runs this from its
// button. The pages are measured first — the measure detector for pages inside
// regions of pieces prepared by measure detection, the page sizes alone for
// other pages — then the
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
  type Preparation,
} from "./campaign-init.ts";
import { buildPieceHead } from "./source-metadata.ts";
import { buildFacsimileMei, initialFacsimileModel } from "./mei-facsimile.ts";
import { tidyMei } from "./mei-format.ts";
import {
  campaignPieces,
  pagesToDetect,
  partitionPages,
  pieceHeader,
  pieceName,
  type DetectedPage,
  type Piece,
} from "./pieces.ts";
import {
  wizard,
  clearFinishedSetup,
  committedNote,
  currentSetup,
  draftSnapshot,
  saveDraft,
  COPYRIGHT_ACKNOWLEDGEMENT,
  type WizardRepo,
} from "./wizard.svelte.ts";
import { discardDraft, readDraft, writeDraft } from "./wizard-draft.ts";
import { ProgressLog } from "./progress-log.svelte.ts";
import { counted } from "./util.ts";
import type { FileChange } from "./forge/types.ts";
import {
  COMMENT_PATH,
  CONFIG_PATH,
  HISTORY_PATH,
  LOCK_PATH,
  STATE_PATH,
  TASK_PATH,
} from "./campaign-tables.ts";

/** What each preparation is called. */
export const PREPARATION_LABELS: Record<Preparation, string> = {
  "measure-detection": "Measure detection",
  "omr-instruments": "Optical music recognition (OMR)",
};

/**
 * What finishing creates, for the step that offers it: the public repository,
 * the address, and what was chosen in the steps before.
 */
export function finishSummary(owner: string): [label: string, value: string][] {
  const name = wizard.handle.trim();
  const pieces = campaignPieces(wizard.pieces);
  const encodings = pieces.filter((piece) => piece.encodingName).length;
  const kinds = Object.keys(PREPARATION_LABELS) as Preparation[];
  const prepared = kinds
    .map((kind) => ({
      label: PREPARATION_LABELS[kind],
      n: pieces.filter((piece) => preparationOf(piece) === kind).length,
    }))
    .filter(({ n }) => n > 0);
  return [
    ["Public repository", wizard.repo?.full_name ?? `${owner}/${name}`],
    ["Address", `${location.host}/${name}`],
    [
      "Content",
      [
        counted(pieces.length, "piece"),
        counted(wizard.images.length, "page"),
        ...(encodings ? [counted(encodings, "encoding")] : []),
      ].join(", "),
    ],
    ["Licence", licenseById(wizard.license).name.split(" — ")[0]],
    ["Reviews per task", `${wizard.reviews}`],
    [
      "Preparation",
      prepared
        .map(({ label, n }) => (prepared.length > 1 ? `${label}: ${n}` : label))
        .join(", "),
    ],
  ];
}

/** The template's text of a selectable licence, named by its SPDX id. */
const licenseTextPath = (id: string): string => `licenses/${id}.txt`;

/**
 * How a piece is prepared: a piece that starts from an uploaded encoding by
 * measure detection, the others as chosen in the preparation step, for the
 * piece itself or for all.
 */
export const preparationOf = (piece: Piece): Preparation =>
  piece.encodingName
    ? "measure-detection"
    : (piece.preparation ?? wizard.preparation);

/** Files the campaign template carries for its own repository, removed from a campaign at init. */
const TEMPLATE_ONLY_PATHS = [
  "CHANGELOG.md",
  "config.example.yaml",
  ...LICENSES.map((license) => licenseTextPath(license.id)),
];

export class CampaignFinisher {
  busy = $state(false);
  error = $state<string | null>(null);
  /**
   * The pages (from 1) the measure detector failed on, while the owner is
   * asked whether to create the campaign without their measures: `run` does,
   * `detectAgain` tries these pages again. Empty otherwise.
   */
  failedPages = $state<number[]>([]);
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
    this.failedPages = [];
  }

  /** Detect the failed pages again, then finish; the results of the other
      pages are cached (measure-detection.ts). */
  detectAgain(): Promise<void> {
    this.reset();
    return this.run();
  }

  /**
   * Every page with its size and, when it lies in a region of a piece
   * prepared by measure detection, its detected measure boxes. One result per
   * page image, not per piece: two pieces sharing a page share its measures.
   * A page in no such region is not sent to the detector: a title page or a
   * page of text belongs to no piece and needs no mark
   * (definitions-and-upload-rules.md), and with OMR the measures are found
   * later, in each piece's measure correction. A page the detector fails on
   * is tried once more; a second failure leaves it without measures, which
   * can be drawn in the measure correction, and names it in `failedPages`. A
   * detector that fails on every page it is asked about stops the finish,
   * before anything is created.
   */
  private async measurePages(): Promise<DetectedPage[]> {
    const pagesOut: DetectedPage[] = [];
    const name = (i: number) =>
      wizard.images[i].path.split("/").pop() ?? `${i + 1}.jpg`;
    // graphic @target is resolved relative to the score file, which sits in
    // the piece's own directory (sources/<piece>/score.mei); the images are
    // shared by every piece and committed at sources/img/.
    const target = (i: number) => `../img/${name(i)}`;
    const detect = pagesToDetect(
      campaignPieces(wizard.pieces),
      (piece) => !usesOmr(preparationOf(piece)),
    );
    const skipped = wizard.images.length - detect.length;
    if (skipped) {
      this.log.step(
        detect.length
          ? "Reading the sizes of the pages outside the pieces"
          : "Reading the page sizes",
        {
          timed: false,
        },
      );
      this.log.detail(
        detect.length
          ? `${counted(skipped, "page lies", "pages lie")} in no region of a piece prepared by measure detection and ${skipped === 1 ? "is" : "are"} not sent to the detector`
          : `No page is sent to the measure detector`,
      );
    }
    this.detection = detect.length
      ? startDetection(
          detect.map((i) => wizard.images[i]),
          measureDetectorUrl,
        )
      : null;
    const failed: number[] = [];
    for (const [i, image] of wizard.images.entries()) {
      const k = detect.indexOf(i);
      if (k < 0 || !this.detection) {
        const { width, height } = await imageSize(image.blob);
        pagesOut.push({ image: target(i), width, height, boxes: [] });
        continue;
      }
      this.log.step(
        `Detecting measures on page ${i + 1} of ${wizard.images.length}`,
      );
      this.log.detail(name(i));
      let result = await this.detection.page(k);
      if (result.detectorFailed) {
        this.log.detail(
          `${name(i)}: the measure detector failed, trying again`,
        );
        result = await this.detection.page(k);
      }
      const { width, height, boxes, tookMs } = result;
      if (result.detectorFailed) {
        failed.push(i);
        this.log.detail(`${name(i)}: the measure detector failed again`);
      } else
        this.log.detail(
          boxes.length
            ? `${name(i)}: ${counted(boxes.length, "measure")} found`
            : `${name(i)}: no measures found`,
        );
      // Detection runs two pages at a time, so how long this await took says
      // nothing; the job reports its own duration.
      this.log.done(tookMs);
      pagesOut.push({ image: target(i), width, height, boxes });
    }
    this.detection = null;
    if (detect.length && failed.length === detect.length)
      throw new Error(
        `the measure detector failed on every page it was asked about (${failed.map((i) => i + 1).join(", ")}). Check that the marked regions contain music pages, or try again in a few minutes`,
      );
    this.failedPages = failed.map((i) => i + 1);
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
    this.failedPages = [];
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
    // Recorded at once, so that a setup left or continued before its name is
    // registered keeps the entries the campaign was committed with. The setup
    // may have been continued again meanwhile, so it is told by its name.
    const { name } = claim;
    const markCommitted = (target: WizardRepo) => {
      const repo = { ...target, committed: true };
      if (wizard.claim?.name === name) {
        wizard.repo = repo;
        saveDraft(user.login, draftSnapshot());
        return;
      }
      const draft = readDraft(user.login, name);
      if (draft) writeDraft({ ...draft, repo });
    };
    const logRepo = ({ step, detail }: ProgressUpdate) => {
      if (step) this.log.step(step);
      if (detail) this.log.detail(detail);
    };
    try {
      // A campaign whose config.yaml is committed already has its tables and
      // scores, and volunteers may be working in it; a retry after a failed
      // registration or topic goes straight to those steps.
      const existing = wizard.repo;
      let committed =
        existing !== null &&
        (existing.committed === true ||
          (await f.getRepoFile(existing.owner, existing.name, CONFIG_PATH)) !=
            null);
      if (existing && committed) markCommitted(existing);
      sameSetup();
      if (!committed && !campaignPieces(wizard.pieces).length)
        throw new Error(
          "every piece is left out, so the campaign would have no tasks. Go back to the pieces and mark regions for at least one of them",
        );
      // The pages are measured before the repository exists, so a detection
      // that fails leaves nothing behind.
      if (!committed && !this.detected)
        this.detected = await this.measurePages();
      sameSetup();
      // The owner decides about pages without a result before anything is
      // created; the next run goes on with the kept detection.
      if (this.failedPages.length) {
        this.busy = false;
        return;
      }
      const repo = await ensureCampaignRepo(f, user.login, logRepo);
      // Creating the repository may have renewed the reservation.
      sameSetup();
      claim = wizard.claim ?? claim;
      let base = "";
      if (!committed) {
        // The commit goes on this head only. A campaign finished from another
        // tab up to here is found on it; one finished later moves the branch,
        // and GitHub refuses the commit.
        ({ sha: base } = await f.getRepoHead(repo.owner, repo.name));
        committed =
          (await f.getRepoFile(repo.owner, repo.name, CONFIG_PATH, base)) !=
          null;
        if (committed)
          this.log.step("The campaign was committed from another tab");
      }
      if (!committed) {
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
        // An OMR piece has no measures yet: its measure correction finds them.
        const split = partitionPages(pieces, detected).map((part, i) =>
          usesOmr(preparationOf(pieces[i]))
            ? part.map((page) => ({ ...page, boxes: [], measures: [] }))
            : part,
        );
        const scores: FileChange[] = [];

        pieces.forEach((piece, i) => {
          const name = pieceName(pieces, piece, wizard.source);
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
              ...pieceHeader(pieces, piece, wizard.source),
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
          // Stage A: facsimile and labelled zones only. The measure body is
          // generated once this piece's measure-correction pre-task validates.
          const model = initialFacsimileModel(split[i]);
          this.log.detail(
            usesOmr(preparationOf(piece))
              ? `${counted(split[i].length, "page")}; staves and measures are found in the measure correction task`
              : `${counted(split[i].length, "page")}, ${split[i].filter((page) => page.measures.length).length} with measures`,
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
        });

        const config = buildCampaignConfig(
          {
            name: wizard.handle.trim(),
            title: wizard.title.trim(),
            description: wizard.description.trim(),
            license,
            required_validations: wizard.reviews,
            pass_threshold: wizard.reviews,
            allow_self_validation: wizard.selfReview && wizard.reviews > 0,
            sourceHeader: {
              title: wizard.source.title,
              composer: wizard.source.composer,
              publisher: wizard.source.publisher,
              date: wizard.source.date,
            },
            images: wizard.images.map((image) => image.path),
            iiif: wizard.images.map((image) => image.iiif ?? ""),
            rightsAcknowledged: wizard.copyrightAccepted
              ? COPYRIGHT_ACKNOWLEDGEMENT.version
              : "",
            pieces: pieces.map((piece) => ({
              id: piece.id,
              kind: "facsimile",
              path: piecePath(piece.id),
              preparation: preparationOf(piece),
              ...(piece.encodingName ? { encoding: uploadPath(piece.id) } : {}),
              zones: piece.zones.map((zone) => ({
                // config records the source's page numbers, 1-based.
                surface: zone.surface + 1,
                ulx: Math.round(zone.ulx),
                uly: Math.round(zone.uly),
                lrx: Math.round(zone.lrx),
                lry: Math.round(zone.lry),
              })),
              header: pieceHeader(pieces, piece, wizard.source),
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
            content: buildTaskCsv(config),
          },
          {
            path: STATE_PATH,
            content: buildStateCsv(config),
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
        this.log.step(`Saving the campaign (${counted(files.length, "file")})`);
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
      if (!repo.committed) markCommitted(repo);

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
      await goto(`/${repo.name}`, { state: { created: true } }).catch(() =>
        location.assign(`/${repo.name}`),
      );
      clearFinishedSetup(user.login);
    } catch (err) {
      console.error("Finishing the campaign failed:", (err as Error).message);
      this.error = `Could not finish the campaign: ${(err as Error).message}`;
      this.busy = false;
      this.log.fail();
    }
  }
}
