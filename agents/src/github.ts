import { createSign } from "node:crypto";
import { spawn } from "node:child_process";

export interface FailureEvent {
  workflow_run: {
    id: number;
    name: string;
    head_sha: string;
    head_branch: string;
    conclusion: string;
    repository: { full_name: string };
  };
}
interface GitHubJob { id: number; name: string; conclusion: string | null; }
interface JobsResponse { jobs: GitHubJob[]; }
interface InstallationTokenResponse { token: string; expires_at: string; }

const installationTokens = new Map<string, { token: string; expiresAt: number }>();

export function isEligibleFailure(run: FailureEvent["workflow_run"]): boolean {
  return run.conclusion === "failure" && /test/i.test(run.name) && !/^buildsentinel\/repair-/i.test(run.head_branch);
}

function token(): string {
  const value = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  if (!value) throw new Error("GITHUB_TOKEN or GH_TOKEN is required for read-only GitHub API access");
  return value;
}

function validateRepository(repository: string): [string, string] {
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(repository);
  if (!match || match[1] === "." || match[1] === ".." || match[2] === "." || match[2] === "..") {
    throw new Error("Invalid GitHub repository identity");
  }
  return [match[1]!, match[2]!];
}

export async function github<T>(repository: string, path: string, init: RequestInit = {}): Promise<T> {
  validateRepository(repository);
  const response = await fetch(`https://api.github.com/repos/${repository}${path}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token()}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers
    }
  });
  if (!response.ok) throw new Error(`GitHub API ${path} returned HTTP ${response.status}`);
  return await response.json() as T;
}

function base64Url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

async function appInstallationToken(repository: string): Promise<string> {
  const cached = installationTokens.get(repository);
  if (cached && cached.expiresAt > Date.now() + 5 * 60_000) return cached.token;
  const [owner, name] = validateRepository(repository);
  const appId = process.env.BUILDSENTINEL_APP_ID;
  const installationId = process.env.BUILDSENTINEL_INSTALLATION_ID;
  const privateKey = process.env.BUILDSENTINEL_APP_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!appId || !installationId || !privateKey) {
    throw new Error("GitHub App credentials are required: set BUILDSENTINEL_APP_ID, BUILDSENTINEL_INSTALLATION_ID, and BUILDSENTINEL_APP_PRIVATE_KEY");
  }
  if (!/^\d+$/.test(installationId)) throw new Error("BUILDSENTINEL_INSTALLATION_ID must be numeric");

  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64Url(JSON.stringify({ iss: appId, iat: now - 60, exp: now + 540 }))}`;
  let jwt: string;
  try {
    const signer = createSign("RSA-SHA256");
    signer.update(unsigned);
    signer.end();
    jwt = `${unsigned}.${signer.sign(privateKey).toString("base64url")}`;
  } catch {
    throw new Error("Unable to sign GitHub App authentication; verify the App private-key configuration");
  }
  const response = await fetch(`https://api.github.com/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${jwt}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ repositories: [name], permissions: { contents: "write", checks: "write" } })
  });
  if (!response.ok) throw new Error(`GitHub App installation-token request returned HTTP ${response.status}`);
  const result = await response.json() as InstallationTokenResponse;
  const expiresAt = Date.parse(result.expires_at);
  if (!result.token || !Number.isFinite(expiresAt)) throw new Error("GitHub returned an invalid installation token response");
  installationTokens.set(repository, { token: result.token, expiresAt });
  return result.token;
}

export async function failedRunLogs(repository: string, runId: number): Promise<string> {
  const result = await github<JobsResponse>(repository, `/actions/runs/${runId}/jobs?per_page=100`);
  const failed = result.jobs.filter((job) => job.conclusion === "failure");
  if (!failed.length) throw new Error("GitHub returned no failed jobs for the failed workflow run");
  const parts: string[] = [];
  for (const job of failed) {
    const response = await fetch(`https://api.github.com/repos/${repository}/actions/jobs/${job.id}/logs`, {
      headers: { Authorization: `Bearer ${token()}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      redirect: "follow"
    });
    if (!response.ok) throw new Error(`GitHub failed-job log download returned HTTP ${response.status}`);
    parts.push(`## ${job.name}\n${sanitize(await response.text())}`);
  }
  return parts.join("\n\n").slice(-80_000);
}

export function sanitize(value: string): string {
  return value
    .replace(/gh[pousr]_[A-Za-z0-9_]{20,}/g, "[REDACTED_GITHUB_TOKEN]")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1[REDACTED]")
    .replace(/((?:api[_-]?key|token|password|secret)[=: ]+)[^\s,;]+/gi, "$1[REDACTED]");
}

export async function findPullRequest(repository: string, head: string, base: string): Promise<string | undefined> {
  const [owner] = validateRepository(repository);
  const existing = await github<{ html_url: string }[]>(
    repository,
    `/pulls?state=all&head=${encodeURIComponent(`${owner}:${head}`)}&base=${encodeURIComponent(base)}`
  );
  return existing[0]?.html_url;
}

export async function publishVerificationCheck(repository: string, sha: string, failedRunId: number, summary: string): Promise<void> {
  const externalId = `buildsentinel:${failedRunId}`;
  const existing = await github<{
    check_runs: { name: string; external_id: string | null; status: string; conclusion: string | null }[]
  }>(repository, `/commits/${sha}/check-runs?per_page=100`);
  const prior = existing.check_runs.find((check) =>
    check.name === "BuildSentinel Independent Review" && check.external_id === externalId
  );
  if (prior) {
    if (prior.status === "completed" && prior.conclusion === "success") return;
    throw new Error("An existing independent-review check did not pass");
  }

  const writeToken = await appInstallationToken(repository);
  const response = await fetch(`https://api.github.com/repos/${repository}/check-runs`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${writeToken}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      name: "BuildSentinel Independent Review",
      head_sha: sha,
      external_id: externalId,
      status: "completed",
      conclusion: "success",
      output: { title: "Independent Omega verification passed", summary: sanitize(summary).slice(0, 6000) }
    })
  });
  if (!response.ok) throw new Error(`Publishing the independent-review check failed with HTTP ${response.status}`);
}

export async function waitForChecks(repository: string, sha: string, timeoutMs: number): Promise<void> {
  const expected = new Set(["BuildSentinel Tests", "SonarQube Cloud"]);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await github<{ check_runs: { name: string; status: string; conclusion: string | null }[] }>(repository, `/commits/${sha}/check-runs?per_page=100`);
    const checks = result.check_runs.filter((check) => expected.has(check.name));
    for (const check of checks) {
      if (check.status === "completed" && check.conclusion !== "success") throw new Error(`Required check ${check.name} concluded ${check.conclusion ?? "without a conclusion"}`);
    }
    if ([...expected].every((name) => checks.some((check) => check.name === name && check.status === "completed" && check.conclusion === "success"))) return;
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
  throw new Error("Timed out waiting for both required GitHub checks; verification is not successful");
}

const GIT_EXECUTABLE = process.platform === "win32"
  ? "C:\\Program Files\\Git\\cmd\\git.exe"
  : "/usr/bin/git";
const GIT_PATH = process.platform === "win32"
  ? "C:\\Program Files\\Git\\cmd"
  : "/usr/bin:/bin";

function nonPrivilegedEnvironment(): NodeJS.ProcessEnv {
  const allowed = ["SYSTEMROOT", "SystemRoot", "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "ComSpec"];
  return {
    PATH: GIT_PATH,
    ...Object.fromEntries(allowed.flatMap((key) => process.env[key] ? [[key, process.env[key]!]] : []))
  };
}

export async function git(args: string[], cwd: string, env: NodeJS.ProcessEnv = nonPrivilegedEnvironment()): Promise<string> {
  const child = spawn(GIT_EXECUTABLE, args, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  if (code !== 0) throw new Error(`git ${args[0]} failed with exit ${code}: ${sanitize(stderr).slice(-3000)}`);
  return stdout.trim();
}

export async function githubTokenEnvironment(repository: string): Promise<NodeJS.ProcessEnv> {
  const value = await appInstallationToken(repository);
  return {
    ...nonPrivilegedEnvironment(),
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${value}`).toString("base64")}`,
    GIT_CONFIG_KEY_1: "credential.helper",
    GIT_CONFIG_VALUE_1: "",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_TERMINAL_PROMPT: "0"
  };
}
