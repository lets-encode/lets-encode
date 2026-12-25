// GitHub implementation of ForgeClient: binds the user's token to the REST calls
// in github-rest.ts. Provider selection happens in index.ts.

import * as gh from "./github-rest.ts";
import type { ForgeClient } from "./types.ts";

export function createGitHubForge(token: string): ForgeClient {
  const pullUrl = (owner: string, repo: string, number: number) =>
    `${gh.WEB}/${owner}/${repo}/pull/${number}`;
  return {
    repoWebUrl: (owner, repo) => `${gh.WEB}/${owner}/${repo}`,
    changeRequestWebUrl: pullUrl,
    userWebUrl: (login) => `${gh.WEB}/${login}`,
    getAuthenticatedUser: () => gh.getAuthenticatedUser(token),
    getUserLogin: (id) => gh.getUserLogin(token, id),
    getRepoById: (id) => gh.getRepoById(token, id),
    searchReposByTopic: (topic) => gh.searchReposByTopic(topic, token),
    createRepoFromTemplate: (opts) => gh.createRepoFromTemplate(token, opts),
    setRepoTopics: async (owner, repo, names) => {
      await gh.setRepoTopics(token, owner, repo, names);
    },
    hasAutomationPolicy: (owner, repo) =>
      gh.hasAutomationPolicy(token, owner, repo),
    ensureAutomationPolicy: (owner, repo) =>
      gh.ensureAutomationPolicy(token, owner, repo),
    waitForRepoContents: (owner, repo, path, opts) =>
      gh.waitForRepoContents(token, owner, repo, path, opts),
    commitFiles: (owner, repo, files, message, opts) =>
      gh.commitFiles(token, owner, repo, files, message, opts),
    getRepoFile: (owner, repo, path, ref, maxBytes) =>
      gh.getRepoFile(token, owner, repo, path, ref, maxBytes),
    getRepoFilesBatch: (repos, paths) =>
      gh.getRepoFilesBatch(token, repos, paths),
    getRepoFileBytes: (owner, repo, path, ref) =>
      gh.getRepoFileBytes(token, owner, repo, path, ref),
    getRepoFileDownloadUrl: (owner, repo, path, ref) =>
      gh.getRepoFileDownloadUrl(token, owner, repo, path, ref),
    getDirDownloadUrls: (owner, repo, dir, ref) =>
      gh.getDirDownloadUrls(token, owner, repo, dir, ref),
    getRepoHead: (owner, repo) => gh.getRepoHead(token, owner, repo),
    getRepoAccess: (owner, repo) => gh.getRepoAccess(token, owner, repo),
    getRepoInfo: (owner, repo) => gh.getRepoInfo(token, owner, repo),
    ensureFork: (owner, repo, opts) => gh.ensureFork(token, owner, repo, opts),
    getBranchHead: (owner, repo, branch) =>
      gh.getBranchHead(token, owner, repo, branch),
    createBranch: (owner, repo, branch, fromSha) =>
      gh.createBranch(token, owner, repo, branch, fromSha),
    fastForwardBranch: (owner, repo, branch, sha) =>
      gh.fastForwardBranch(token, owner, repo, branch, sha),
    deleteBranch: (owner, repo, branch) =>
      gh.deleteBranch(token, owner, repo, branch),
    createPullRequest: (owner, repo, opts) =>
      gh.createPullRequest(token, owner, repo, opts),
    openChangePr: (owner, repo, opts) =>
      gh.openChangePr(token, owner, repo, opts),
    getPullRequestState: (owner, repo, number) =>
      gh.getPullRequestState(token, owner, repo, number),
    getPullRequestHead: async (owner, repo, number) =>
      (await gh.getPullRequestDetails(token, owner, repo, number)).headSha,
    findOpenChangeRequest: async (owner, repo, userId, branchPrefix) => {
      const pr = (await gh.listOpenPullRequests(token, owner, repo)).find(
        (p) =>
          String(p.user.id) === userId &&
          p.head.repo !== null &&
          p.head.ref.startsWith(branchPrefix),
      );
      if (!pr) return null;
      const [headOwner, headRepo] = pr.head.repo!.full_name.split("/");
      return {
        number: pr.number,
        html_url: pullUrl(owner, repo, pr.number),
        headSha: pr.head.sha,
        createdAt: pr.created_at,
        head: { owner: headOwner, repo: headRepo, branch: pr.head.ref },
      };
    },
    getPullRequestHeadRepo: async (owner, repo, number) => {
      const { headRepo } = await gh.getPullRequestDetails(
        token,
        owner,
        repo,
        number,
      );
      const [headOwner, headName] = headRepo.split("/");
      return headOwner && headName
        ? { owner: headOwner, repo: headName }
        : null;
    },
    listOpenChangeRequests: (owner, repo) =>
      gh.listOpenPullRequests(token, owner, repo),
    listCommentsBy: (owner, repo, number, userId) =>
      gh.listCommentsBy(token, owner, repo, number, userId),
    commentOnPullRequest: (owner, repo, number, body) =>
      gh.commentOnPr(token, owner, repo, number, body),
    closePullRequest: (owner, repo, number, comment) =>
      comment
        ? gh.commentAndClosePr(token, owner, repo, number, comment)
        : gh.closePullRequest(token, owner, repo, number),
    reopenPullRequest: (owner, repo, number) =>
      gh.reopenPullRequest(token, owner, repo, number),
    getLastIssueComment: (owner, repo, number) =>
      gh.getLastIssueComment(token, owner, repo, number),
    listWorkflowRuns: (owner, repo, workflow, filter) =>
      gh.listWorkflowRuns(token, owner, repo, workflow, filter),
    getWorkflowRun: (owner, repo, runId) =>
      gh.getWorkflowRun(token, owner, repo, runId),
    getWorkflowRunJobs: (owner, repo, runId) =>
      gh.getWorkflowRunJobs(token, owner, repo, runId),
    dispatchWorkflow: (owner, repo, workflow, ref) =>
      gh.dispatchWorkflow(token, owner, repo, workflow, ref),
    getRepoSubscription: (owner, repo) =>
      gh.getRepoSubscription(token, owner, repo),
    ignoreRepoNotifications: (owner, repo) =>
      gh.ignoreRepoNotifications(token, owner, repo),
  };
}
