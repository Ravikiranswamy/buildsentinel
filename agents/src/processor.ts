import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type FailureEvent, failedRunLogs, findPullRequest, github, githubTokenEnvironment, git, isEligibleFailure, publishVerificationCheck, sanitize, waitForChecks } from "./github.js";
import { RunLog } from "./log.js";
import { parseJsonResult, runRole } from "./omega.js";
import { canCreatePullRequest, isTerminal, StateStore, workKey, type WorkItem } from "./state.js";
import { runTirion } from "./worker.js";

interface Diagnosis { rootCause: string; evidence: string[]; confidence: number; suggestedFix: string; }
interface Review { approved: boolean; findings: string[]; rationale: string; }
const root = resolve(import.meta.dirname, "../..");
const store = new StateStore(join(root, "agents", ".omega", "buildsentinel-state.json"));

export async function processFailure(event: FailureEvent): Promise<void> {
  const run = event.workflow_run;
  if (!run || !isEligibleFailure(run)) return;
  const repository = run.repository?.full_name;
  if (!repository) throw new Error("Failed workflow event has no repository identity");
  const key = workKey(repository, run.id, run.head_sha);
  const log = await RunLog.open(root, run.id);
  let item = await store.get(key);
  if (item && isTerminal(item)) {
    await log.write("duplicate-terminal-event", { key, status: item.status });
    return;
  }
  if (item?.status === "verified" && item.repairBranch) {
    const repoInfo = await github<{ default_branch: string }>(repository, "");
    const base = run.head_branch || repoInfo.default_branch;
    const url = await findPullRequest(repository, item.repairBranch, base);
    if (url) await store.update(key, (current) => ({ ...required(current), status: "pr-created", pullRequestUrl: url }));
    return;
  }
  item = await store.update(key, (current) => current ?? ({ key, repository, runId: run.id, headSha: run.head_sha, workflowName: run.name, status: "detected", updatedAt: new Date().toISOString() }));
  const owner = `pid-${process.pid}-${Date.now()}`;
  if (!await store.claim(key, owner)) {
    await log.write("duplicate-event-already-claimed", { key });
    return;
  }
  const heartbeat = setInterval(() => { void store.claim(key, owner).catch(() => undefined); }, 60_000);
  try {
    await log.write("failure-detected", { key, workflowName: run.name, branch: run.head_branch, sha: run.head_sha });
    const failureLog = item.status === "detected" || item.status === "diagnosing" ? await failedRunLogs(repository, run.id) : "";
    if (!item.diagnosis) {
      await setStage(key, "diagnosing");
      const diagnosisText = await runRole("diagnosis", JSON.stringify({ run, failureLog }), store, key);
      const diagnosis = parseJsonResult<Diagnosis>(diagnosisText);
      if (!diagnosis.rootCause || !Array.isArray(diagnosis.evidence) || diagnosis.evidence.length === 0 || !diagnosis.suggestedFix) throw new Error("Diagnosis omitted the root cause, evidence, or suggested fix");
      item = await store.update(key, (current) => ({ ...required(current), status: "diagnosed", diagnosis: sanitize(JSON.stringify(diagnosis)).slice(0, 12_000) }));
      await log.write("diagnosis-complete", { confidence: diagnosis.confidence, evidenceCount: diagnosis.evidence.length });
    }
    item = await requiredItem(key);
    const workspace = await prepareWorktree(item);
    const task = `Repair this failing test run in the current worktree only. Read and apply the root-cause analysis below. Do not use credentials, access the network, push, commit, or create a pull request. Do not run tests or claim verification. The supervisor pushes this proposed repair to an isolated branch; GitHub-hosted read-only jobs will run tests and SonarQube before any PR exists. If evidence is inadequate, stop and explain.\n\nDiagnosis:\n${item.diagnosis}`;
    const changedBefore = await git(["status", "--porcelain"], workspace);
    if (!item.repairSummary) {
      await setStage(key, "repairing");
      if (!changedBefore) {
        const summary = await runTirion(workspace, task);
        const changed = await git(["status", "--porcelain"], workspace);
        if (!changed) throw new Error("Tirion returned without changing any tracked or untracked files");
        item = await store.update(key, (current) => ({ ...required(current), status: "repaired", repairSummary: sanitize(summary).slice(0, 8000) }));
      } else {
        item = await store.update(key, (current) => ({ ...required(current), status: "repaired", repairSummary: "Recovered existing uncommitted worktree changes after restart; Tirion was not re-run." }));
      }
      await log.write("repair-ready", { worktree: "isolated", recovered: Boolean(changedBefore) });
    }
    item = await requiredItem(key);
    const branch = item.repairBranch ?? `buildsentinel/repair-${run.id}-${run.head_sha.slice(0, 7)}`;
    item = await store.update(key, (current) => ({ ...required(current), status: "sonar", repairBranch: branch }));
    const repairSha = await commitAndPush(workspace, branch, item.headSha, repository);
    item = await store.update(key, (current) => ({ ...required(current), repairSha }));
    await waitForChecks(repository, repairSha, 45 * 60_000);
    item = await store.update(key, (current) => ({ ...required(current), status: "sonar-passed", testPassed: true, checksPassed: true, sonarPassed: true }));
    await log.write("required-checks-passed", { checkRuns: ["BuildSentinel Tests", "SonarQube Cloud"] });
    item = await requiredItem(key);
    if (!item.verification) {
      await setStage(key, "reviewing");
      const reviewText = await runRole("verification", JSON.stringify({ diagnosis: item.diagnosis, repairSummary: item.repairSummary, tests: "passed", sonarQualityGate: "passed" }), store, key);
      const review = parseJsonResult<Review>(reviewText);
      if (review.approved !== true || !review.rationale) throw new Error(`Independent verification rejected the patch: ${review.findings?.join("; ") || "no approval"}`);
      await publishVerificationCheck(repository, repairSha, run.id, review.rationale);
      item = await store.update(key, (current) => ({ ...required(current), status: "verified", verification: JSON.stringify(review) }));
    }
    if (!canCreatePullRequest(item)) throw new Error("PR gate invariant failed: required verification flags are absent");
    await log.write("independent-review-published", { branch, commit: item.repairSha });
  } catch (error) {
    const reason = sanitize(error instanceof Error ? error.message : String(error));
    await store.update(key, (current) => ({ ...required(current), status: "blocked", blockedReason: reason.slice(0, 4000) }));
    await log.write("workflow-blocked", { reason });
    throw error;
  } finally {
    clearInterval(heartbeat);
    await store.release(key, owner);
  }
}

async function prepareWorktree(item: WorkItem): Promise<string> {
  const branch = item.repairBranch ?? `buildsentinel/repair-${item.runId}-${item.headSha.slice(0, 7)}`;
  const path = item.workspacePath ?? join(root, ".buildsentinel-worktrees", String(item.runId));
  await mkdir(join(root, ".buildsentinel-worktrees"), { recursive: true });
  if (!existsSync(path)) {
    const hooks = await mkdtemp(join(tmpdir(), "buildsentinel-empty-hooks-"));
    try {
      await git(["-c", `core.hooksPath=${hooks}`, "-c", "credential.helper=", "fetch", `https://github.com/${item.repository}.git`, item.headSha], root, await githubTokenEnvironment(item.repository));
      await git(["-c", `core.hooksPath=${hooks}`, "worktree", "add", "-b", branch, path, item.headSha], root);
    } finally {
      await rm(hooks, { recursive: true, force: true });
    }
  }
  await store.update(item.key, (current) => ({ ...required(current), workspacePath: path, repairBranch: branch }));
  return path;
}

async function commitAndPush(workspace: string, branch: string, sha: string, repository: string): Promise<string> {
  const hooks = await mkdtemp(join(tmpdir(), "buildsentinel-empty-hooks-"));
  try {
    const changed = await git(["status", "--porcelain"], workspace);
    if (changed) {
      await git(["-c", `core.hooksPath=${hooks}`, "-c", "credential.helper=", "add", "-A"], workspace);
      await git(["-c", `core.hooksPath=${hooks}`, "-c", "user.name=BuildSentinel", "-c", "user.email=buildsentinel[bot]@users.noreply.github.com", "commit", "-m", `Fix CI failure at ${sha.slice(0, 7)}`], workspace);
    }
    await git(["-c", `core.hooksPath=${hooks}`, "-c", "credential.helper=", "push", `https://github.com/${repository}.git`, `${branch}:refs/heads/${branch}`], workspace, await githubTokenEnvironment(repository));
    return await git(["rev-parse", "HEAD"], workspace);
  } finally {
    await rm(hooks, { recursive: true, force: true });
  }
}

async function setStage(key: string, status: WorkItem["status"]): Promise<void> { await store.update(key, (current) => ({ ...required(current), status })); }
async function requiredItem(key: string): Promise<WorkItem> { return required(await store.get(key)); }
function required(item: WorkItem | undefined): WorkItem { if (!item) throw new Error("BuildSentinel state record is missing"); return item; }
export const projectRoot = root;
