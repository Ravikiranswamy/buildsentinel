import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export type Stage = "detected" | "diagnosing" | "diagnosed" | "repairing" | "repaired" | "testing" | "tested" | "sonar" | "sonar-passed" | "reviewing" | "verified" | "pr-created" | "blocked";
export interface WorkItem {
  key: string;
  repository: string;
  runId: number;
  headSha: string;
  workflowName: string;
  status: Stage;
  updatedAt: string;
  diagnosis?: string;
  repairSummary?: string;
  testPassed?: boolean;
  checksPassed?: boolean;
  sonarPassed?: boolean;
  verification?: string;
  pullRequestUrl?: string;
  checkpoints?: Record<string, unknown>;
  agentResults?: Record<string, string>;
  repairSha?: string;
  workspacePath?: string;
  leaseOwner?: string;
  leaseExpiresAt?: string;
  repairBranch?: string;
  blockedReason?: string;
  repairPatchHashes?: string[];
}
export interface StateFile { version: 1; items: Record<string, WorkItem>; }

function leaseOwnerAlive(owner: string): boolean {
  const match = /^pid-(\d+)-\d+$/.exec(owner);
  if (!match) return true;
  const pid = Number(match[1]);
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export function workKey(repository: string, runId: number, headSha: string): string {
  if (!repository || !Number.isSafeInteger(runId) || runId < 1 || !/^[a-f0-9]{7,64}$/i.test(headSha)) throw new Error("Invalid GitHub workflow identity");
  return `${repository.toLowerCase()}#${runId}@${headSha.toLowerCase()}`;
}

export class StateStore {
  constructor(readonly file: string) {}

  async get(key: string): Promise<WorkItem | undefined> {
    const state = await this.read();
    return state.items[key];
  }

  async update(key: string, mutate: (current: WorkItem | undefined) => WorkItem): Promise<WorkItem> {
    return this.withLock(async () => {
      const state = await this.read();
      const next = mutate(state.items[key]);
      if (next.key !== key) throw new Error("State key mismatch");
      state.items[key] = { ...next, updatedAt: new Date().toISOString() };
      await mkdir(dirname(this.file), { recursive: true });
      await this.writeAtomic(state);
      return state.items[key];
    });
  }

  async claim(key: string, owner: string, leaseMs = 2 * 60 * 60_000): Promise<boolean> {
    return this.withLock(async () => {
      const state = await this.read();
      const current = state.items[key];
      if (!current || isTerminal(current)) return false;
      const expiry = Date.parse(current.leaseExpiresAt ?? "");
      if (current.leaseOwner && current.leaseOwner !== owner && expiry > Date.now() && leaseOwnerAlive(current.leaseOwner)) return false;
      state.items[key] = { ...current, leaseOwner: owner, leaseExpiresAt: new Date(Date.now() + leaseMs).toISOString(), updatedAt: new Date().toISOString() };
      await this.writeAtomic(state);
      return true;
    });
  }

  async release(key: string, owner: string): Promise<void> {
    await this.withLock(async () => {
      const state = await this.read();
      const current = state.items[key];
      if (!current || current.leaseOwner !== owner) return;
      const { leaseOwner: _owner, leaseExpiresAt: _expiry, ...released } = current;
      state.items[key] = released;
      await this.writeAtomic(state);
    });
  }

  private async writeAtomic(state: StateFile): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    await rename(temporary, this.file);
  }

  async read(): Promise<StateFile> {
    try {
      const value: unknown = JSON.parse(await readFile(this.file, "utf8"));
      if (!value || typeof value !== "object" || (value as StateFile).version !== 1 || typeof (value as StateFile).items !== "object") throw new Error("Invalid BuildSentinel state format");
      return value as StateFile;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, items: {} };
      throw error;
    }
  }

  private async withLock<T>(operation: () => Promise<T>): Promise<T> {
    await mkdir(dirname(this.file), { recursive: true });
    const lock = `${this.file}.lock`;
    const deadline = Date.now() + 30_000;
    let handle;
    while (!handle) {
      try { handle = await open(lock, "wx"); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        try {
          const owner = Number((await readFile(lock, "utf8")).trim());
          if (Number.isSafeInteger(owner) && owner > 0) {
            try { process.kill(owner, 0); } catch (probe) {
              if ((probe as NodeJS.ErrnoException).code === "ESRCH") await rm(lock, { force: true });
            }
          } else if (Date.now() - (await stat(lock)).mtimeMs > 60_000) await rm(lock, { force: true });
        } catch (probe) {
          if ((probe as NodeJS.ErrnoException).code === "ENOENT") continue;
        }
        if (Date.now() >= deadline) throw new Error("Timed out waiting for BuildSentinel state lock");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    try {
      await handle.writeFile(String(process.pid));
      return await operation();
    } finally {
      await handle.close();
      await rm(lock, { force: true });
    }
  }
}

export function isTerminal(item: WorkItem): boolean {
  return item.status === "pr-created" || item.status === "blocked";
}

export function canCreatePullRequest(item: WorkItem): boolean {
  return item.testPassed === true && item.checksPassed === true && item.sonarPassed === true && item.status === "verified" && Boolean(item.verification);
}
