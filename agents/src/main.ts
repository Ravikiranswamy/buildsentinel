import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { github, isEligibleFailure, type FailureEvent } from "./github.js";
import { processFailure, projectRoot } from "./processor.js";
import { RunLog } from "./log.js";
import { isTerminal, StateStore } from "./state.js";
import { remainingSupervisorMs, resumeSupervisorWindow } from "./supervisor-window.js";

interface WorkflowRuns { workflow_runs: FailureEvent["workflow_run"][]; }
const state = new StateStore(join(projectRoot, "agents", ".omega", "buildsentinel-state.json"));
async function eventFile(path: string): Promise<FailureEvent> { return JSON.parse(await readFile(path, "utf8")) as FailureEvent; }

async function daemon(hours: number): Promise<void> {
  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository) throw new Error("GITHUB_REPOSITORY is required for polling mode");
  const window = await resumeSupervisorWindow(join(projectRoot, "agents", ".omega", "buildsentinel-supervisor-window.json"), hours);
  const end = Date.parse(window.endsAt);
  const reportLog = await RunLog.open(projectRoot, 0);
  await reportLog.write("supervisor-window-resumed", { repository, startedAt: window.startedAt, endsAt: window.endsAt, remainingMs: remainingSupervisorMs(window) });
  try {
    while (Date.now() < end) {
      const runs = await github<WorkflowRuns>(repository, "/actions/runs?status=completed&per_page=100");
      const failed = runs.workflow_runs.filter(isEligibleFailure);
      for (const run of failed) {
        const key = `${repository.toLowerCase()}#${run.id}@${run.head_sha.toLowerCase()}`;
        const existing = await state.get(key);
        if (existing && isTerminal(existing)) continue;
        try { await processFailure({ workflow_run: { ...run, repository: { full_name: repository } } }); }
        catch (error) { await reportLog.write("failure-run-blocked", { runId: run.id, reason: error instanceof Error ? error.message : String(error) }); }
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(60_000, Math.max(0, end - Date.now()))));
    }
  } finally {
    await writeMorningReport();
  }
}

async function writeMorningReport(): Promise<void> {
  const records = Object.values((await state.read()).items);
  const lines = ["# BuildSentinel AI morning report", "", `Generated: ${new Date().toISOString()}`, "", "This report reflects persisted execution records; it does not infer success from missing evidence.", ""];
  if (!records.length) lines.push("No failed test runs were processed.");
  for (const item of records) lines.push(`## ${item.repository} run ${item.runId}`, `- Workflow: ${item.workflowName}`, `- Commit: ${item.headSha}`, `- Status: ${item.status}`, `- Tests: ${item.testPassed === true ? "passed" : item.testPassed === false ? "failed" : "not verified"}`, `- GitHub test + Sonar checks: ${item.checksPassed === true ? "passed" : item.checksPassed === false ? "failed" : "not verified"}`, `- SonarQube: ${item.sonarPassed === true ? "quality gate passed" : item.sonarPassed === false ? "failed" : "not verified"}`, `- Pull request: ${item.pullRequestUrl ?? "not created"}`, `- Blocker: ${item.blockedReason ?? "none recorded"}`, "");
  const path = join(projectRoot, "runs", `morning-report-${new Date().toISOString().replace(/[:.]/g, "-")}.md`);
  const { mkdir, writeFile } = await import("node:fs/promises");
  await mkdir(join(projectRoot, "runs"), { recursive: true });
  await writeFile(path, `${lines.join("\n")}\n`, "utf8");
}

const args = process.argv.slice(2);
if (args.includes("--daemon")) await daemon(Number(process.env.BUILDSENTINEL_HOURS ?? 6));
else {
  const flag = args.indexOf("--event-file");
  const path = flag >= 0 ? args[flag + 1] : process.env.GITHUB_EVENT_PATH;
  if (!path) throw new Error("Use --event-file <path> or set GITHUB_EVENT_PATH");
  await processFailure(await eventFile(path));
}
