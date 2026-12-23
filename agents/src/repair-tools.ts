import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, relative, resolve, sep, join } from "node:path";
import { jsonObjectSchema, tool, type JsonObject } from "@future-agi/omega-core";
import { git } from "./github.js";
import { StateStore } from "./state.js";

const MAX_FILE_BYTES = 80_000;
const MAX_PATCH_BYTES = 64_000;
const readInput = jsonObjectSchema({ path: { type: "string", maxLength: 500 } }, { required: ["path"], additionalProperties: false });
const patchInput = jsonObjectSchema({ patch: { type: "string", maxLength: MAX_PATCH_BYTES } }, { required: ["patch"], additionalProperties: false });

export function createRepairTools(workspace: string, store: StateStore, key: string) {
  return [
    tool({
      name: "read_workspace_file",
      description: "Read one bounded, non-secret text file inside the isolated repair worktree.",
      inputSchema: readInput,
      annotations: { title: "Read Repair File", readOnly: true, destructive: false, idempotent: true, risk: "low", approval: { mode: "never", reason: "Reads one bounded text file inside the isolated worktree." } },
      async execute(input) {
        const path = input.path;
        if (typeof path !== "string") throw new Error("path must be a string");
        return { path, content: await readWorkspaceFile(workspace, path) };
      }
    }),
    tool({
      name: "apply_repair_patch",
      description: "Apply a minimal unified text diff inside the isolated repair worktree. Duplicate patches are recognized after restart.",
      inputSchema: patchInput,
      mutating: true,
      annotations: { title: "Apply Repair Patch", readOnly: false, destructive: false, idempotent: false, risk: "medium", approval: { mode: "never", reason: "Changes are confined to the isolated repair worktree and are checked by git apply." } },
      async execute(input) {
        const patch = input.patch;
        if (typeof patch !== "string") throw new Error("patch must be a string");
        return await applyRepairPatch(workspace, store, key, patch);
      }
    })
  ];
}

export async function readWorkspaceFile(workspace: string, path: string): Promise<string> {
  const relativePath = safeRelativePath(path);
  assertNonSecretPath(relativePath);
  const root = await realpath(workspace);
  const file = resolve(root, relativePath);
  if (!within(root, file)) throw new Error("File path escapes the repair worktree");
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_FILE_BYTES) throw new Error("Only regular text files up to 80 KB may be read");
  const resolved = await realpath(file);
  if (!within(root, resolved)) throw new Error("File symlink escapes the repair worktree");
  const data = await readFile(resolved);
  if (data.includes(0)) throw new Error("Binary files are not available to the repair agent");
  return data.toString("utf8");
}

export async function applyRepairPatch(workspace: string, store: StateStore, key: string, patch: string): Promise<JsonObject> {
  const files = validatePatch(patch);
  const hash = createHash("sha256").update(patch).digest("hex");
  const prior = await store.get(key);
  if (!prior) throw new Error("Repair state is missing");
  if (prior.repairPatchHashes?.includes(hash)) return { status: "already_applied", files };

  const directory = await mkdtemp(join(tmpdir(), "buildsentinel-omega-patch-"));
  const patchFile = join(directory, "repair.patch");
  try {
    await writeFile(patchFile, patch, { encoding: "utf8", flag: "wx" });
    try {
      await git(["apply", "--check", "--whitespace=error", patchFile], workspace);
    } catch (checkError) {
      try {
        await git(["apply", "--reverse", "--check", "--whitespace=error", patchFile], workspace);
        await rememberPatch(store, key, hash);
        return { status: "already_applied", files };
      } catch {
        throw checkError;
      }
    }
    await git(["apply", "--whitespace=error", patchFile], workspace);
    await rememberPatch(store, key, hash);
    return { status: "applied", files };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function validatePatch(patch: string): string[] {
  if (!patch.trim() || Buffer.byteLength(patch, "utf8") > MAX_PATCH_BYTES) throw new Error("Patch must be non-empty and at most 64 KB");
  if (/^(?:GIT binary patch|rename from |rename to |copy from |copy to |Subproject commit )/m.test(patch)) throw new Error("Only text unified diffs are accepted");
  const changed: string[] = [];
  const headers = [...patch.matchAll(/^(?:---|\+\+\+) (.+)$/gm)];
  if (headers.length < 2 || headers.length % 2 !== 0) throw new Error("Patch must contain paired unified-diff file headers");
  for (const header of headers) {
    const raw = header[1]!.split("\t", 1)[0]!.trim();
    if (raw === "/dev/null") continue;
    const match = /^[ab]\/([^\s]+)$/.exec(raw);
    if (!match) throw new Error("Patch paths must be relative a/ or b/ paths without quoting");
    const path = safeRelativePath(match[1]!);
    assertNonSecretPath(path);
    if (header[0].startsWith("+++ ")) changed.push(path);
  }
  if (!changed.length) throw new Error("Patch contains no destination files");
  return [...new Set(changed)];
}

function safeRelativePath(path: string): string {
  if (!path || path.includes("\\") || path.includes("\0") || isAbsolute(path) || /^[A-Za-z]:/.test(path)) throw new Error("Path must be a relative workspace path using forward slashes");
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) throw new Error("Path traversal is not permitted");
  return parts.join(sep);
}

function assertNonSecretPath(path: string): void {
  const parts = path.split(/[\\/]/).map((part) => part.toLowerCase());
  if (parts.some((part) => part === ".git" || part === ".omega" || part === "node_modules" || part.startsWith(".env") || part.includes("secret") || part.includes("credential") || /\.(?:pem|key|p12|pfx)$/.test(part))) {
    throw new Error("Secret, credential, runtime, and dependency paths are not available to the repair agent");
  }
}

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return Boolean(path) && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function rememberPatch(store: StateStore, key: string, hash: string): Promise<void> {
  await store.update(key, (current) => {
    if (!current) throw new Error("Repair state disappeared while saving patch receipt");
    return { ...current, repairPatchHashes: [...new Set([...(current.repairPatchHashes ?? []), hash])] };
  });
}
