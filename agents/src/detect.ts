import { appendFile, readFile } from "node:fs/promises";
import { isEligibleFailure, failedRunLogs, type FailureEvent } from "./github.js";

const eventPath = process.env.GITHUB_EVENT_PATH;
if (!eventPath) throw new Error("GITHUB_EVENT_PATH is required");
const event = JSON.parse(await readFile(eventPath, "utf8")) as FailureEvent;
const run = event.workflow_run;
const summaryPath = process.env.GITHUB_STEP_SUMMARY;
if (!run || !isEligibleFailure(run)) {
  if (summaryPath) await appendFile(summaryPath, "BuildSentinel: event is not an eligible failed test run.\n");
} else {
  const logs = await failedRunLogs(run.repository.full_name, run.id);
  if (summaryPath) {
    await appendFile(summaryPath, [
      "# BuildSentinel failure detected",
      "",
      `- Workflow: ${run.name}`,
      `- Run: ${run.id}`,
      `- Commit: ${run.head_sha}`,
      `- Sanitized failed-job log characters retrieved: ${logs.length}`,
      "",
      "Detection is read-only; the persistent local supervisor handles repair."
    ].join("\n") + "\n");
  }
  console.log(`Detected failed test run ${run.id} (${run.name}); no write action was taken.`);
}
