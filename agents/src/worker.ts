import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

function tirionEnvironment(): NodeJS.ProcessEnv {
  const allowed = ["PATH", "Path", "SYSTEMROOT", "SystemRoot", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOME", "TIRION_HOME", "TEMP", "TMP", "ComSpec"];
  return Object.fromEntries(allowed.flatMap((key) => process.env[key] ? [[key, process.env[key]!]] : []));
}

export async function runTirion(workspace: string, task: string, timeoutSeconds = 1800): Promise<string> {
  const executable = process.env.TIRION_BIN || (process.platform === "win32" ? "tirion.exe" : "tirion");
  const resultFile = join(tmpdir(), `buildsentinel-tirion-${process.pid}-${Date.now()}.txt`);
  const args = ["--prompt", task, "--format", "jsonl", "--access", "workspace", "--prompt-permission-mode", "fail-on-ask", "--timeout", String(timeoutSeconds), "--output-last-message", resultFile];
  const child = spawn(executable, args, { cwd: workspace, env: tirionEnvironment(), windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  const code = await new Promise<number | null>((resolveCode, reject) => {
    child.once("error", reject);
    child.once("close", resolveCode);
  });
  if (code !== 0) throw new Error(`Tirion exited ${code}: ${stderr.replace(/((?:token|secret|api[_-]?key)[=: ]+)[^\s,;]+/gi, "$1[REDACTED]").slice(-2000)}`);
  const { readFile } = await import("node:fs/promises");
  const output = await readFile(resultFile, "utf8");
  if (!output.trim()) throw new Error("Tirion produced no final response");
  return output.trim();
}
