import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

const secretPatterns = [/((?:token|password|secret|api[_-]?key)[=: ]+)[^\s,;]+/gi, /gh[pousr]_[A-Za-z0-9_]{20,}/g, /sk-[A-Za-z0-9_-]{16,}/g];
function scrub(value: string): string {
  return secretPatterns.reduce((text, pattern) => text.replace(pattern, "$1[REDACTED]"), value).slice(0, 12_000);
}

export class RunLog {
  private constructor(readonly file: string) {}

  static async open(root: string, runId: number): Promise<RunLog> {
    const directory = join(root, "runs");
    await mkdir(directory, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    return new RunLog(join(directory, `${timestamp}-workflow-${runId}.jsonl`));
  }

  async write(event: string, details: Record<string, unknown> = {}): Promise<void> {
    const safe: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(details)) {
      if (/token|secret|password|api.?key/i.test(key)) continue;
      safe[key] = typeof value === "string" ? scrub(value) : value;
    }
    await appendFile(this.file, `${JSON.stringify({ timestamp: new Date().toISOString(), event, ...safe })}\n`, { encoding: "utf8", mode: 0o600 });
  }
}
