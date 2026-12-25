// The forge abstraction: the interface the app codes against, so a
// second provider (GitLab, …) is a drop-in — selection happens in index.ts,
// per-deployment values in config.ts. The GitHub implementation is github.ts,
// built over the REST calls in github-rest.ts.

import type {
  FileChange,
  GitHubUser,
  RepoData,
  RepoSummary,
  RepoRef,
  RepoFiles,
  WorkflowRunInfo,
  WorkflowJobInfo,
  OpenPullRequest,
  PullRequestComment,
} from "./github-rest.ts";

export type {
  FileChange,
  GitHubUser,
  RepoData,
  RepoSummary,
  WorkflowRunInfo,
  WorkflowJobInfo,
  PullRequestComment,
};

/** A repo's default branch, its head commit SHA, and whether the user can push. */
export interface RepoHead {
  branch: string;
  sha: string;
  /** The tree of `sha`, the base a commit on this head is built from. */
  treeSha: string;
  canPush: boolean;
}

/** A reference to an opened pull/merge request. */
export interface ChangeRequest {
  number: number;
  html_url: string;
  /** The head commit SHA — identifies the CI run the request triggers. */
  headSha: string;
  /** When the forge created the request (ISO); its runs start after it. */
  createdAt?: string;
}

/** A ChangeRequest whose head branch the client created itself. */
export interface OpenedChangeRequest extends ChangeRequest {
  /** The repo (upstream or the user's fork) and branch the PR's head lives in. */
  head: { owner: string; repo: string; branch: string };
}

/** The forge operations the app needs, independent of provider. */
export interface ForgeClient {
  /** The repo's page on the forge's website. */
  repoWebUrl(owner: string, repo: string): string;
  /** A change request's page on the forge's website. */
  changeRequestWebUrl(owner: string, repo: string, number: number): string;
  /** An account's page on the forge's website. */
  userWebUrl(login: string): string;
  /**
   * The authenticated user + the scopes their token actually holds; null when
   * the token is rejected (401). Throws on any other failure.
   */
  getAuthenticatedUser(): Promise<{ user: GitHubUser; scopes: string } | null>;
  /** Resolve a numeric account id to its current login, or null. Memoised. */
  getUserLogin(id: number): Promise<string | null>;
  /** Resolve a numeric repo id to its current owner/name, or null. Memoised. */
  getRepoById(id: number): Promise<RepoRef | null>;
  /** Repos tagged with `topic` that the user can see. */
  /** The repos with `topic`; `incomplete` when the forge's search stopped
      before it was done. */
  searchReposByTopic(
    topic: string,
  ): Promise<{ repos: RepoSummary[]; incomplete: boolean }>;
  /** Create a repo from a template into `owner`'s account. */
  createRepoFromTemplate(opts: {
    templateOwner: string;
    templateRepo: string;
    name: string;
    description: string;
    isPrivate: boolean;
    owner: string;
  }): Promise<RepoData>;
  /** Replace a repo's topics. */
  setRepoTopics(owner: string, repo: string, names: string[]): Promise<void>;
  /**
   * Whether the repo has the setting that lets the campaign automation run
   * for change requests; null when the user may not read it.
   */
  hasAutomationPolicy(owner: string, repo: string): Promise<boolean | null>;
  /** Create that setting unless the repo has it. */
  ensureAutomationPolicy(owner: string, repo: string): Promise<void>;
  /** Poll until `path` appears in the repo, returning its content. */
  waitForRepoContents(
    owner: string,
    repo: string,
    path: string,
    opts?: { attempts?: number; delayMs?: number },
  ): Promise<string>;
  /**
   * Commit several files in one commit, removing `opts.deletePaths` in the same
   * one; `opts.baseSha` enables optimistic concurrency. `opts.newBranch`
   * creates that branch at the commit, on `baseSha`. `opts.onCommit` is given
   * the commit's SHA before the branch moves to it. `opts.onUpload` reports
   * how many of the binary files have been uploaded.
   */
  commitFiles(
    owner: string,
    repo: string,
    files: FileChange[],
    message: string,
    opts?: {
      baseSha?: string;
      baseTreeSha?: string;
      branch?: string;
      newBranch?: string;
      deletePaths?: string[];
      onUpload?: (uploaded: number, total: number) => void;
      onCommit?: (sha: string) => void;
    },
  ): Promise<string>;
  /** A repo file's UTF-8 content, or null if absent or, with `maxBytes`,
      larger than that (checked before the content is downloaded). */
  getRepoFile(
    owner: string,
    repo: string,
    path: string,
    ref?: string,
    maxBytes?: number,
  ): Promise<string | null>;
  /** The same text files of several repos, each read at its default branch's
      head, in the order of `repos`; null for a repo that cannot be read. Null
      when the client cannot read in batches (e.g. anonymously). */
  getRepoFilesBatch(
    repos: Array<{ owner: string; repo: string }>,
    paths: string[],
  ): Promise<Array<RepoFiles | null> | null>;

  getRepoFileBytes(
    owner: string,
    repo: string,
    path: string,
    ref?: string,
  ): Promise<Blob | null>;
  /** A temporary direct-download URL for a repo file (tokenised for private repos). */
  getRepoFileDownloadUrl(
    owner: string,
    repo: string,
    path: string,
    ref?: string,
  ): Promise<string | null>;
  /** A repo directory's files mapped to their temporary download URLs, in one request. */
  getDirDownloadUrls(
    owner: string,
    repo: string,
    dir: string,
    ref?: string,
  ): Promise<Record<string, string>>;
  /** The repo's default branch head + whether the user can push. */
  getRepoHead(owner: string, repo: string): Promise<RepoHead>;
  /** The current user's repository access and the repository visibility. */
  getRepoAccess(
    owner: string,
    repo: string,
  ): Promise<{ isPrivate: boolean; canPush: boolean }>;
  /** A repository's data by owner/name, or null if it doesn't exist. */
  getRepoInfo(owner: string, repo: string): Promise<RepoData | null>;
  /** Ensure the user has a fork, waiting until it's ready. */
  ensureFork(
    owner: string,
    repo: string,
    opts?: { attempts?: number; delayMs?: number },
  ): Promise<{ owner: string; repo: string }>;
  /** The commit a branch points at, or null when there is no such branch. */
  getBranchHead(
    owner: string,
    repo: string,
    branch: string,
  ): Promise<string | null>;
  /** Create a branch at `fromSha`. */
  createBranch(
    owner: string,
    repo: string,
    branch: string,
    fromSha: string,
  ): Promise<void>;
  /** Fast-forward an existing branch to `sha`; false if that isn't a fast-forward. */
  fastForwardBranch(
    owner: string,
    repo: string,
    branch: string,
    sha: string,
  ): Promise<boolean>;
  /** Delete a branch; an already-gone ref counts as success. */
  deleteBranch(owner: string, repo: string, branch: string): Promise<void>;
  /** Open a pull/merge request. */
  createPullRequest(
    owner: string,
    repo: string,
    opts: { title: string; head: string; base: string; body: string },
  ): Promise<ChangeRequest>;
  /**
   * Commit `files` to a fresh branch (in the repo or the user's fork) and open
   * a PR upstream. The branch starts at `baseSha` when given, else at the
   * default branch's head. `baseTreeSha` is the tree of `baseSha`.
   */
  openChangePr(
    owner: string,
    repo: string,
    opts: {
      branch: string;
      files: FileChange[];
      message: string;
      title: string;
      body: string;
      baseSha?: string;
      baseTreeSha?: string;
    },
  ): Promise<OpenedChangeRequest>;
  /** A pull/merge request's current state: 'open' or 'closed'. */
  getPullRequestState(
    owner: string,
    repo: string,
    number: number,
  ): Promise<string>;
  /** The commit a pull/merge request's head branch points at. */
  getPullRequestHead(
    owner: string,
    repo: string,
    number: number,
  ): Promise<string>;
  /** The newest open pull/merge request by account `userId` whose head
      branch starts with `branchPrefix`; null when there is none. */
  findOpenChangeRequest(
    owner: string,
    repo: string,
    userId: string,
    branchPrefix: string,
  ): Promise<OpenedChangeRequest | null>;
  /** The repo a pull/merge request's head branch is in; null when that repo
      no longer exists. */
  getPullRequestHeadRepo(
    owner: string,
    repo: string,
    number: number,
  ): Promise<{ owner: string; repo: string } | null>;
  /** The repo's open pull/merge requests, newest first. */
  listOpenChangeRequests(
    owner: string,
    repo: string,
  ): Promise<OpenPullRequest[]>;
  /** The comments account `userId` made on a pull/merge request, oldest first. */
  listCommentsBy(
    owner: string,
    repo: string,
    number: number,
    userId: string,
  ): Promise<PullRequestComment[]>;
  /** Post a comment on a pull/merge request. */
  commentOnPullRequest(
    owner: string,
    repo: string,
    number: number,
    body: string,
  ): Promise<PullRequestComment>;
  /** Close a pull/merge request without merging it, after posting `comment`
      on it when given. */
  closePullRequest(
    owner: string,
    repo: string,
    number: number,
    comment?: string,
  ): Promise<void>;
  /** Reopen a closed pull/merge request. */
  reopenPullRequest(owner: string, repo: string, number: number): Promise<void>;
  /** The most recent comment on a pull/merge request, or null. */
  getLastIssueComment(
    owner: string,
    repo: string,
    number: number,
  ): Promise<string | null>;
  /** The authenticated user's notification subscription for a repo, or null if unset. */
  getRepoSubscription(
    owner: string,
    repo: string,
  ): Promise<{ subscribed: boolean; ignored: boolean } | null>;
  /** Mute all of the repo's notifications (web + email) for the authenticated user. */
  ignoreRepoNotifications(owner: string, repo: string): Promise<void>;
  /** The most recent CI runs of `workflow`, newest first, optionally narrowed by trigger event or head commit. */
  listWorkflowRuns(
    owner: string,
    repo: string,
    workflow: string,
    filter?: { event?: string; headSha?: string },
  ): Promise<WorkflowRunInfo[]>;
  /** One CI run by id. */
  getWorkflowRun(
    owner: string,
    repo: string,
    runId: number,
  ): Promise<WorkflowRunInfo>;
  /** A CI run's jobs with their steps, in execution order. */
  getWorkflowRunJobs(
    owner: string,
    repo: string,
    runId: number,
  ): Promise<WorkflowJobInfo[]>;
  /** Start a CI run of `workflow` on `ref`. Needs push access. */
  dispatchWorkflow(
    owner: string,
    repo: string,
    workflow: string,
    ref: string,
  ): Promise<void>;
}
