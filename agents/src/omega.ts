import { OmegaRuntime, ProviderRegistry, createProviderFromModel, type AgentSpec } from "@future-agi/omega-core";
import diagnosisJson from "../roles/diagnosis.agent.json" with { type: "json" };
import verificationJson from "../roles/verification.agent.json" with { type: "json" };
import { StateStore } from "./state.js";
import { executeRoleWorkflow } from "./durable-workflow.js";

const diagnosis = diagnosisJson as AgentSpec;
const verification = verificationJson as AgentSpec;
const model = process.env.BUILDSENTINEL_MODEL ?? "openai:gpt-4o-mini";

function runtime(): OmegaRuntime {
  if (model === "echo") throw new Error("BuildSentinel refuses the echo model for diagnosis or verification");
  const providers = new ProviderRegistry().register(createProviderFromModel(model));
  return new OmegaRuntime({ providers });
}

export async function runRole(
  role: "diagnosis" | "verification",
  prompt: string,
  store: StateStore,
  key: string
): Promise<string> {
  const previous = await store.get(key);
  const completed = previous?.agentResults?.[role];
  if (completed) return completed;
  const source = role === "diagnosis" ? diagnosis : verification;
  const agent: AgentSpec = { ...source, model };
  return executeRoleWorkflow({ role, prompt, agent, runtime: runtime(), store, key });
}

export function parseJsonResult<T>(text: string): T {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("Omega agent did not return a JSON object");
  return JSON.parse(text.slice(start, end + 1)) as T;
}

export function isEchoConfigured(): boolean {
  return model === "echo";
}

export function modelReadiness(): string {
  return isEchoConfigured() ? "BUILDSENTINEL_MODEL must name a real provider/model; echo is not accepted for verification" : "configured model selected; provider credentials are checked when the agent runs";
}
