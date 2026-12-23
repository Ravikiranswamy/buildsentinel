# BuildSentinel Local Readiness

Status: **not ready to begin the six-hour run**. The existing-profile Tirion worker probe failed because the AppContainer could not create its `workspaces` directory (`Access is denied`). A sandbox-contained temporary-profile probe also failed: without a provider it could not answer, and a one-launch local-Ollama override then failed telemetry/tool-output storage initialization (`The handle is invalid`). Review held further worker retries as unsandboxed, so none ran. `storage.workspace_directory` is not documented as a fix for this specific error. A real BuildSentinel diagnosis call with `ollama:qwen3:8b` succeeded, but live GitHub failure-to-repair and human-approval protections remain unverified. Do not start the run until these blockers are resolved and verified.

## Evidence recorded

- **Tirion worker (historical success, then current failure):** An earlier `runTirion(process.cwd(), ...)` returned `BUILDSENTINEL_WORKER_PROBE_OK` after its AppContainer workspace directory was allowed. In this task, `tirion config show storage.workspace_directory` reported `source default`; the requested Local override was not applied. A fresh no-file-change `tirion --prompt` probe then failed creating `%LOCALAPPDATA%\\Packages\\sandbox.{<runtime-id>}\\AC\\Tirion\\workspaces`: Windows returned `Access is denied (os error 5)`, and Tirion reported that the session's shell sandbox keeps its home read-only. The settings UI could not be opened because another process already controls desktop input; the settings CLI exposes no direct `set` command. No Tirion settings were changed, and no private run logs were read. The exact-directory retry was not executed: review classified it as requiring Tirion to run outside the sandbox, so no grant or bypass was applied. The requested `.gitignore` entry `.tirion-workspaces/` was already present in the worktree and was left unchanged.
- **Documented workspace alternatives checked:** Tirion's `storage.workspace_directory` relocates a workspace's databases, code index, session logs and runtime files for new sessions; it does not relocate the home-level `TIRION_HOME/workspaces/registry.toml` or avoid creating that parent directory. An explicit `TIRION_HOME` selects a separate profile with its own settings and sign-ins. A fresh temporary home stayed within the sandbox but the initial probe reported no provider; a one-launch local Ollama override then failed telemetry setup and tool-output root claim (`The handle is invalid`), so that alternative did not verify worker execution. `tirion storage move` returns manual instructions (`executed: false`) and requires a separate target; no move was performed. A persistent home outside the repair worktree would require broader sandbox access; a per-worktree home would be a separate profile requiring sign-in. The documented whole-home move would relocate the full home, including `auth/` credentials, and requires stopping Tirion and redirecting every host; placing that home inside the worker-accessible workspace would expose the profile to the worker boundary, so it is not a safe workaround. No documented alternative was verified that preserves the existing profile while staying within the current `--access workspace` boundary.
- **Omega model/provider:** `src/omega.ts` uses Omega Core 1.4.2's `createProviderFromModel(model)`. The officially supported `ollama:` route uses Ollama's native `/api/chat` at `http://localhost:11434` by default, with no local API key; `BUILDSENTINEL_MODEL=ollama:qwen3:8b` is the supported model selection. Omega's Ollama provider separates Qwen3 thinking from answer content, and BuildSentinel extracts the workflow envelope's `content` and removes any embedded `<think>` blocks before returning role results. One real diagnosis call returned clean JSON. The separate OpenAI route still does not accept Tirion ChatGPT OAuth as `OPENAI_API_KEY`.
- Tests using Omega's `EchoModelProvider` are simulations only, not real provider calls.

## Local command record (not a run request)

The validation commands below were run in this task. The previous instruction to set `storage.workspace_directory` is removed: Tirion docs did not establish it as a fix for this specific AppContainer denial.

```powershell
# Tirion worker probe failed; do not retry outside the current sandbox.
$env:BUILDSENTINEL_MODEL = 'ollama:qwen3:8b'
npm.cmd run typecheck
npm.cmd test
npm.cmd run check:scaffold
npm.cmd run validate
npm.cmd run workflow:validate
npm.cmd run framework
omega.cmd eval --spec omega.agent.json --suite omega.eval.json --json
omega.cmd simulate --spec omega.agent.json --scenario omega.simulation.json --json
```

The eval and simulation checks use `echo`; they are deterministic simulations, not live-model calls. The Qwen3 diagnosis call used the actual `BUILDSENTINEL_MODEL` route. Tirion worker execution remains unverified; no sandbox bypass or setting change was made.

## External prerequisites and limits

- The local Ollama provider route was verified with a real model call. The default OpenAI route still requires its own `OPENAI_API_KEY`; Tirion ChatGPT OAuth is not interchangeable with it.
- **GitHub auth diagnosis:** The Windows-user device flow reported completion and a refreshable token, but sandboxed `gh auth status` still returned HTTP 401. In the sandbox, `APPDATA` is set while `XDG_CONFIG_HOME`, `GH_CONFIG_DIR`, `GH_TOKEN`, and `GITHUB_TOKEN` are unset; GitHub CLI documentation therefore selects `%APPDATA%\\GitHub CLI`. The host login process's config/credential-store path was not inspected, so a path mismatch is unconfirmed; the sandbox could instead see an invalid or differently scoped credential-store entry. No credential value was read. GitHub CLI documents `GH_TOKEN` as an environment override; a protected sandbox secret binding would be the supported non-printing bridge, but none is configured in this session. The recent BuildSentinel Tests run list returned one pass and no failures, so no qualifying event was available. Repository approval settings and live recovery remain unverified.
- The Windows Tirion worker remains blocked: the AppContainer workspace directory creation failed, and the exact-path retry was refused because it would require running outside the sandbox. No private Tirion logs were read.
- This readiness task did not commit, push, create a PR, change external settings, or start the six-hour run.

## Local validation results

- `npm.cmd run typecheck` — passed.
- `npm.cmd test` — passed: 16 tests, including lease recovery, persisted-deadline recovery, completed-checkpoint recovery without a duplicate model step, report timestamp/evidence, and Qwen thinking cleanup.
- `npm.cmd run validate` — passed.
- `npm.cmd run workflow:validate` — passed.
- `npm.cmd run framework` — passed: 6 files, 0 errors, 0 warnings.
- `omega.cmd eval --spec omega.agent.json --suite omega.eval.json --json` — passed: 6/6 cases with the default `echo` provider. This is deterministic simulation, not a real model call.
- `omega.cmd simulate --spec omega.agent.json --scenario omega.simulation.json --json` — passed: 5/5 turns with the `echo` provider. This is operator rehearsal, not a real model call.
- `npm.cmd run check:scaffold` — passed with expanded placeholder detection for tool and skill files; no guard check was weakened. `approval_request` retains `approval.mode: always`; documentation search remains limited to bounded local `README.md`/`AGENTS.md` results; ticket output remains a response-only draft, not saved or submitted.
- **Real Omega provider probe** — passed through the actual diagnosis workflow using `ollama:qwen3:8b`; role output parsed as JSON, contained no `<think>` markup, and was not a simulation.
- **Remote CI status** — Tirion CI reported BuildSentinel Tests and SonarQube Cloud passing for base SHA `ebe4963b44cb4c9d6363b06aefa4be836c5ebb28` on `main`. These checks do not cover the dirty working-tree changes. The local authenticated GitHub CLI returned HTTP 401, so no live failed-run or repository-approval settings could be verified.
- **Tirion workspace setting** — not changed; effective value remains default. Latest worker probe failed with AppContainer workspace creation `Access is denied`.

The current `npm` PowerShell shim is blocked by `PSSecurityException`; use `npm.cmd` for the commands above.

## Decision

Do **not** begin the six-hour run yet. Start only after local validation passes, a genuine Omega model call succeeds with the supported auth route, and external GitHub/Sonar prerequisites are verified. The six-hour deadline must persist across restarts; deleting `agents/.omega/buildsentinel-supervisor-window.json` explicitly resets it for a deliberate new run.
