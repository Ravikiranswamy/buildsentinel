import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { canCreatePullRequest, StateStore, workKey } from "../src/state.js";
import { isEligibleFailure, publishVerificationCheck, sanitize, waitForChecks } from "../src/github.js";
import { parseJsonResult } from "../src/omega.js";
import { executeRoleWorkflow } from "../src/durable-workflow.js";
import { remainingSupervisorMs, resumeSupervisorWindow, supervisorWindowExpired } from "../src/supervisor-window.js";
import { EchoModelProvider, OmegaRuntime, ProviderRegistry, type AgentSpec } from "@future-agi/omega-core";
import { approvalHandoff, searchLocalDocs, ticketDraft, scaffoldTools } from "../tools.js";

const directory = await mkdtemp(join(tmpdir(), "buildsentinel-tests-"));
after(async () => { await rm(directory, { recursive: true, force: true }); });

test("quickstart tools are bounded local-only behaviors with the runtime approval gate preserved", async () => {
  const approvalTool = scaffoldTools[0];
  assert.ok(approvalTool);
  assert.equal(approvalTool.annotations?.approval?.mode, "always");
  const handoff = approvalHandoff("send a message");
  assert.equal(handoff.status, "human_review_required");
  assert.equal(handoff.externalActionPerformed, false);
  assert.match(String(handoff.note), /does not approve or execute/);
  assert.throws(() => approvalHandoff(" "), /action must contain/);

  const draft = ticketDraft("Title", "Description");
  assert.equal(draft.status, "draft_only");
  assert.equal(draft.submitted, false);
  assert.throws(() => ticketDraft("", "Description"), /title must contain/);

  const docs = join(directory, "tool-docs");
  await mkdir(docs, { recursive: true });
  await writeFile(join(docs, "README.md"), Array.from({ length: 12 }, (_, index) => `Needle result ${index} ${"x".repeat(600)}`).join("\n"));
  await writeFile(join(docs, "AGENTS.md"), "needle in operating rules\n");
  await writeFile(join(docs, "secrets.md"), "needle outside the allowed documentation scope\n");
  const result = await searchLocalDocs("NEEDLE", docs);
  const matches = result.matches as { file: string; text: string }[];
  assert.equal(matches.length, 10);
  assert.equal(result.truncated, true);
  assert.ok(matches.every((match) => ["README.md", "AGENTS.md"].includes(match.file)));
  assert.ok(matches.every((match) => match.text.length <= 500));
  await assert.rejects(searchLocalDocs(" ", docs), /query must contain/);
});

test("supervisor restart resumes the persisted deadline without granting a fresh window", async () => {
  const path = join(directory, "supervisor-window.json");
  const first = await resumeSupervisorWindow(path, 6, 1_000_000);
  const restarted = await resumeSupervisorWindow(path, 6, 1_000_000 + 2 * 60 * 60_000);
  assert.deepEqual(restarted, first);
  assert.equal(remainingSupervisorMs(restarted, 1_000_000 + 2 * 60 * 60_000), 4 * 60 * 60_000);
  assert.equal(supervisorWindowExpired(restarted, Date.parse(first.endsAt)), true);
});

test("failure identity deduplicates exact repository, run, and commit", () => {
  const first = workKey("Org/Repo", 42, "abcdef0123456789");
  assert.equal(first, "org/repo#42@abcdef0123456789");
  assert.equal(workKey("ORG/REPO", 42, "ABCDEF0123456789"), first);
  assert.throws(() => workKey("org/repo", 0, "not-a-sha"));
});

test("failure intake excludes non-tests and prevents recursive repair-run loops", () => {
  const run = { id: 1, name: "Unit Tests", head_sha: "abcdef0123456", head_branch: "main", conclusion: "failure", repository: { full_name: "org/repo" } };
  assert.equal(isEligibleFailure(run), true);
  assert.equal(isEligibleFailure({ ...run, name: "Lint" }), false);
  assert.equal(isEligibleFailure({ ...run, head_branch: "buildsentinel/repair-2-abcdef0" }), false);
});

test("state updates are atomic and serialize concurrent mutations", async () => {
  const store = new StateStore(join(directory, "state.json"));
  await Promise.all(Array.from({ length: 12 }, (_, index) => {
    const key = `repo#${index}@abcdef0123456`;
    return store.update(key, () => ({ key, repository: "repo", runId: index + 1, headSha: "abcdef0123456", workflowName: "CI Tests", status: "detected", updatedAt: "" }));
  }));
  const result = await store.read();
  assert.equal(Object.keys(result.items).length, 12);
  assert.equal(result.version, 1);
  assert.match(await readFile(join(directory, "state.json"), "utf8"), /"items"/);
});

test("a live lease prevents duplicate event workers and releases for restart recovery", async () => {
  const key = "org/repo#66@abcdef0123456";
  const store = new StateStore(join(directory, "lease.json"));
  await store.update(key, () => ({ key, repository: "org/repo", runId: 66, headSha: "abcdef0123456", workflowName: "CI Tests", status: "detected", updatedAt: "" }));
  assert.equal(await store.claim(key, "worker-a"), true);
  assert.equal(await store.claim(key, "worker-b"), false);
  await store.release(key, "worker-a");
  assert.equal(await store.claim(key, "worker-b"), true);
  await store.release(key, "worker-b");
});

test("a replacement process immediately reclaims a live-duration lease from a dead worker", async () => {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  const deadPid = child.pid;
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => resolve());
  });
  assert.ok(deadPid);

  const path = join(directory, "crash-recovery.json");
  const store = new StateStore(path);
  const key = "org/repo#67@abcdef0123456";
  await store.update(key, () => ({
    key, repository: "org/repo", runId: 67, headSha: "abcdef0123456", workflowName: "CI Tests",
    status: "diagnosed", updatedAt: "", leaseOwner: `pid-${deadPid}-${Date.now()}`,
    leaseExpiresAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString()
  }));
  assert.equal(await new StateStore(path).claim(key, `pid-${process.pid}-${Date.now()}`), true);
});

test("PR gate refuses a missing or failed verification and accepts only complete evidence", () => {
  const base = { key: "r#1@abcdef0123456", repository: "r", runId: 1, headSha: "abcdef0123456", workflowName: "CI Tests", updatedAt: "", diagnosis: "cause", testPassed: true, checksPassed: true, sonarPassed: true, verification: "approved", status: "verified" as const };
  assert.equal(canCreatePullRequest({ ...base, testPassed: false }), false);
  assert.equal(canCreatePullRequest({ ...base, sonarPassed: false }), false);
  assert.equal(canCreatePullRequest({ ...base, checksPassed: false }), false);
  assert.equal(canCreatePullRequest({ ...base, verification: undefined }), false);
  assert.equal(canCreatePullRequest(base), true);
});

test("required GitHub checks cannot pass when Sonar is missing or failed", async () => {
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "unit-test-token";
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ check_runs: [{ name: "BuildSentinel Tests", status: "completed", conclusion: "success" }] }), { status: 200 });
    await assert.rejects(waitForChecks("org/repo", "abcdef0123456", 0), /Timed out waiting/);
    globalThis.fetch = async () => new Response(JSON.stringify({ check_runs: [{ name: "BuildSentinel Tests", status: "completed", conclusion: "success" }, { name: "SonarQube Cloud", status: "completed", conclusion: "failure" }] }), { status: 200 });
    await assert.rejects(waitForChecks("org/repo", "abcdef0123456", 1000), /SonarQube Cloud concluded failure/);
    globalThis.fetch = async () => new Response(JSON.stringify({ check_runs: [{ name: "BuildSentinel Tests", status: "completed", conclusion: "success" }, { name: "SonarQube Cloud", status: "completed", conclusion: "success" }] }), { status: 200 });
    await waitForChecks("org/repo", "abcdef0123456", 1000);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = originalToken;
  }
});

test("publishing a review check requires dedicated GitHub App credentials", async () => {
  const originalFetch = globalThis.fetch;
  const keys = ["GITHUB_TOKEN", "BUILDSENTINEL_APP_ID", "BUILDSENTINEL_INSTALLATION_ID", "BUILDSENTINEL_APP_PRIVATE_KEY"] as const;
  const originals = new Map(keys.map((key) => [key, process.env[key]]));
  process.env.GITHUB_TOKEN = "unit-test-read-token";
  delete process.env.BUILDSENTINEL_APP_ID;
  delete process.env.BUILDSENTINEL_INSTALLATION_ID;
  delete process.env.BUILDSENTINEL_APP_PRIVATE_KEY;
  globalThis.fetch = async () => new Response(JSON.stringify({ check_runs: [] }), { status: 200 });
  try {
    await assert.rejects(publishVerificationCheck("org/repo", "abcdef0123456", 99, "approved"), /BUILDSENTINEL_APP_ID/);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of keys) {
      const value = originals.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("checkpoint and role receipts survive a new process reading the state file", async () => {
  const path = join(directory, "restart.json");
  const first = new StateStore(path);
  const key = "org/repo#77@abcdef0123456";
  await first.update(key, () => ({ key, repository: "org/repo", runId: 77, headSha: "abcdef0123456", workflowName: "CI Tests", status: "diagnosing", updatedAt: "", checkpoints: { diagnosis: { phase: "after_superstep", nextNodeIds: ["agent"] } }, agentResults: { diagnosis: "saved diagnosis" } }));
  const restarted = new StateStore(path);
  assert.deepEqual((await restarted.get(key))?.checkpoints?.diagnosis, { phase: "after_superstep", nextNodeIds: ["agent"] });
  assert.equal((await restarted.get(key))?.agentResults?.diagnosis, "saved diagnosis");
});

test("Omega 1.4.2 workflow checkpoints and stores its completed role output", async () => {
  const key = "org/repo#88@abcdef0123456";
  const store = new StateStore(join(directory, "omega.json"));
  await store.update(key, () => ({ key, repository: "org/repo", runId: 88, headSha: "abcdef0123456", workflowName: "CI Tests", status: "diagnosing", updatedAt: "" }));
  const agent: AgentSpec = { id: "checkpoint-test", name: "Checkpoint test", instructions: "Answer with the supplied input.", model: "echo", tools: [] };
  const runtime = new OmegaRuntime({ providers: new ProviderRegistry().register(new EchoModelProvider()) });
  const answer = await executeRoleWorkflow({ role: "diagnosis", prompt: "workflow evidence", agent, runtime, store, key });
  assert.match(answer, /Echo: workflow evidence/);
  assert.equal((await store.get(key))?.checkpoints?.diagnosis && ((await store.get(key))?.checkpoints?.diagnosis as { phase: string }).phase, "finished");
  assert.equal((await store.get(key))?.agentResults?.diagnosis, answer);
});

test("GitHub log redaction and Omega JSON parsing reject absent evidence", () => {
  assert.equal(sanitize("token=abc123 ghp_123456789012345678901234"), "token=[REDACTED] [REDACTED_GITHUB_TOKEN]");
  assert.deepEqual(parseJsonResult<{ approved: boolean }>('answer: {"approved":true}'), { approved: true });
  assert.throws(() => parseJsonResult("not JSON"));
});
