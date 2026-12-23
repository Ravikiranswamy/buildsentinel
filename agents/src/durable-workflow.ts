import { AgentWorkflowRunner, type AgentWorkflow, type AgentSpec, type OmegaRuntime } from "@future-agi/omega-core";
import { StateStore } from "./state.js";

/** Executes a role as a real Omega graph step; every Omega checkpoint is synchronously written to StateStore. */
export async function executeRoleWorkflow(input: {
  role: "diagnosis" | "repair" | "verification";
  prompt: string;
  agent: AgentSpec;
  runtime: OmegaRuntime;
  store: StateStore;
  key: string;
}): Promise<string> {
  const graph: AgentWorkflow = {
    id: `${input.agent.id}-workflow`,
    name: input.agent.name,
    description: input.agent.description,
    entryNodeIds: ["input"],
    outputNodeId: "agent",
    nodes: [
      { id: "input", kind: "input", label: "Evidence", description: "Untrusted failure context." },
      { id: "agent", kind: "agent", label: input.agent.name, description: input.agent.description, config: { agent: input.agent as unknown as import("@future-agi/omega-core").JsonObject } }
    ],
    edges: [{ id: "evidence-to-agent", source: "input", target: "agent", kind: "next" }]
  };
  const runner = new AgentWorkflowRunner({
    runtime: input.runtime,
    agents: [input.agent],
    durability: "sync",
    onEvent: async (event) => {
      if (event.kind === "workflow.finished" && event.output !== undefined) {
        const result = flatten(event.output);
        await input.store.update(input.key, (current) => {
          if (!current) throw new Error("Workflow state disappeared before result was saved");
          return { ...current, agentResults: { ...current.agentResults, [input.role]: result } };
        });
      }
    },
    onCheckpoint: async (checkpoint) => {
      await input.store.update(input.key, (current) => {
        if (!current) throw new Error("Workflow state disappeared during checkpoint");
        return { ...current, checkpoints: { ...current.checkpoints, [input.role]: checkpoint } };
      });
    }
  });
  const saved = (await input.store.get(input.key))?.checkpoints?.[input.role] as import("@future-agi/omega-core").AgentWorkflowCheckpoint | undefined;
  if (saved?.phase === "finished") {
    const completedOutput = (saved.state as { nodes?: Record<string, unknown> }).nodes?.agent;
    if (completedOutput === undefined) throw new Error("Finished Omega checkpoint has no saved agent output");
    const recovered = flatten(completedOutput);
    await input.store.update(input.key, (current) => {
      if (!current) throw new Error("Workflow state disappeared before recovered result was saved");
      return { ...current, agentResults: { ...current.agentResults, [input.role]: recovered } };
    });
    return recovered;
  }
  const result = saved
    ? await runner.resume(graph, { input: input.prompt }, { checkpoint: saved })
    : await runner.run(graph, { input: input.prompt });
  if (result.status !== "succeeded") throw new Error(`${input.agent.name} workflow ended with ${result.status}`);
  return flatten(result.output);
}

/** Keep Qwen3's private reasoning out of role results if a backend embeds it in answer text. */
export function cleanRoleAnswer(text: string): string {
  return text
    .replace(/<think(?:\s[^>]*)?>[\s\S]*?<\/think\s*>/gi, "")
    .replace(/<think(?:\s[^>]*)?>[\s\S]*$/i, "")
    .trim();
}

function flatten(output: unknown): string {
  const content = output && typeof output === "object" && !Array.isArray(output) && "content" in output && typeof output.content === "string" ? output.content : undefined;
  const text = content ?? (typeof output === "string" ? output : Array.isArray(output) ? output.map((part) => part && typeof part === "object" && "text" in part ? String((part as { text: unknown }).text) : "").join("\n") : JSON.stringify(output));
  return cleanRoleAnswer(text).replace(/gh[pousr]_[A-Za-z0-9_]{20,}/g, "[REDACTED_GITHUB_TOKEN]").replace(/((?:token|secret|api[_-]?key)[=: ]+)[^\s,;]+/gi, "$1[REDACTED]");
}
