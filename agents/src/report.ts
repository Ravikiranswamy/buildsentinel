import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { WorkItem } from "./state.js";

/** Writes an evidence-based morning report and returns its timestamped path. */
export async function writeMorningReport(root: string, records: WorkItem[], generatedAt = new Date().toISOString()): Promise<string> {
  const lines = ["# BuildSentinel AI morning report", "", `Generated: ${generatedAt}`, "", "This report reflects persisted execution records; it does not infer success from missing evidence.", ""];
  if (!records.length) lines.push("No failed test runs were processed.");
  for (const item of records) lines.push(
    `## ${item.repository} run ${item.runId}`,
    `- Workflow: ${item.workflowName}`,
    `- Commit: ${item.headSha}`,
    `- Status: ${item.status}`,
    `- Tests: ${item.testPassed === true ? "passed" : item.testPassed === false ? "failed" : "not verified"}`,
    `- GitHub test + Sonar checks: ${item.checksPassed === true ? "passed" : item.checksPassed === false ? "failed" : "not verified"}`,
    `- SonarQube: ${item.sonarPassed === true ? "quality gate passed" : item.sonarPassed === false ? "failed" : "not verified"}`,
    `- Pull request: ${item.pullRequestUrl ?? "not created"}`,
    `- Blocker: ${item.blockedReason ?? "none recorded"}`,
    ""
  );
  const directory = join(root, "runs");
  await mkdir(directory, { recursive: true });
  const path = join(directory, `morning-report-${generatedAt.replace(/[:.]/g, "-")}.md`);
  await writeFile(path, `${lines.join("\n")}\n`, "utf8");
  return path;
}
