import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { jsonObjectSchema, tool, type JsonObject } from "@future-agi/omega-core";

const MAX_QUERY_LENGTH = 200;
const MAX_MATCHES = 10;
const MAX_DOCUMENT_BYTES = 128_000;

const scaffoldToolInput = jsonObjectSchema({}, {
  additionalProperties: true,
  description: "Arguments for local-only BuildSentinel capabilities."
});

export const scaffoldTools = [
  tool({
    name: "approval_request",
    description: "Return a human-review handoff; never approve or execute the requested action.",
    inputSchema: scaffoldToolInput,
    annotations: {
      title: "Approval Request",
      readOnly: false,
      destructive: false,
      idempotent: true,
      risk: "high",
      approval: {
        mode: "always",
        reason: "Require explicit approval to invoke this handoff tool; it never executes the requested external action."
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200
      },
      provenance: {
        kind: "local",
        source: "omega init"
      }
    },
    async execute(input) {
      return approvalHandoff(requiredText(input, "action", 500));
    }
  }),
  tool({
    name: "search_docs",
    description: "Search only package-local README.md and AGENTS.md, returning at most 10 bounded matches.",
    inputSchema: scaffoldToolInput,
    annotations: {
      title: "Search Docs",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Reads only the package-local README.md and AGENTS.md."
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200
      },
      provenance: {
        kind: "local",
        source: "omega init"
      }
    },
    async execute(input) {
      return searchLocalDocs(requiredText(input, "query", MAX_QUERY_LENGTH));
    }
  }),
  tool({
    name: "create_ticket",
    description: "Prepare a response-only local ticket draft; does not save or submit it.",
    inputSchema: scaffoldToolInput,
    annotations: {
      title: "Draft Ticket",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Returns a draft only and has no persistence or external connector."
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200
      },
      provenance: {
        kind: "local",
        source: "omega init"
      }
    },
    async execute(input) {
      return ticketDraft(requiredText(input, "title", 200), requiredText(input, "description", 4_000));
    }
  })
];

/** This message is a handoff only; Omega's always-approval policy is the actual tool gate. */
export function approvalHandoff(action: string): JsonObject {
  const requestedAction = action.trim();
  if (!requestedAction || requestedAction.length > 500) throw new Error("action must contain 1-500 characters");
  return {
    status: "human_review_required",
    requestedAction,
    externalActionPerformed: false,
    note: "This tool does not approve or execute the requested action. Obtain separate explicit approval before acting."
  };
}

function requiredText(input: JsonObject, key: string, maxLength: number): string {
  const value = input[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`${key} must be a non-empty string`);
  const text = value.trim();
  if (text.length > maxLength) throw new Error(`${key} must be at most ${maxLength} characters`);
  return text;
}

/** Search only package-local docs with bounded file and result sizes. */
export async function searchLocalDocs(query: string, root = process.cwd()): Promise<JsonObject> {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized || normalized.length > MAX_QUERY_LENGTH) throw new Error(`query must contain 1-${MAX_QUERY_LENGTH} characters`);
  const matches: JsonObject[] = [];
  let totalMatches = 0;
  const packageRoot = await realpath(root);
  for (const file of ["README.md", "AGENTS.md"]) {
    const path = join(packageRoot, file);
    let info: Awaited<ReturnType<typeof lstat>>;
    try { info = await lstat(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_DOCUMENT_BYTES) continue;
    const lines = (await readFile(path, "utf8")).split(/\r?\n/);
    lines.forEach((text, index) => {
      if (!text.toLocaleLowerCase().includes(normalized)) return;
      totalMatches += 1;
      if (matches.length < MAX_MATCHES) matches.push({ file, line: index + 1, text: text.slice(0, 500) });
    });
  }
  return { query: query.trim(), matches, truncated: totalMatches > matches.length };
}

/** A response-only draft: no storage or network operation. */
export function ticketDraft(title: string, description: string): JsonObject {
  const cleanTitle = title.trim();
  const cleanDescription = description.trim();
  if (!cleanTitle || cleanTitle.length > 200) throw new Error("title must contain 1-200 characters");
  if (!cleanDescription || cleanDescription.length > 4_000) throw new Error("description must contain 1-4000 characters");
  return {
    status: "draft_only",
    title: cleanTitle,
    description: cleanDescription,
    submitted: false,
    note: "This draft was not saved or submitted to an external service."
  };
}
