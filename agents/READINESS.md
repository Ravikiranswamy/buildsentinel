# BuildSentinel Local Readiness

Status: **not ready to begin the six-hour run**. The headless Tirion worker/model probe succeeded, but Omega's configured OpenAI provider has no supported OpenAI Codex/ChatGPT OAuth integration in installed `@future-agi/omega-core` 1.4.2, and required external credentials/permissions remain unverified. Do not begin the run until those are resolved and the local checks below pass.

## Evidence recorded

- **Actual Tirion worker, real authenticated call:** `runTirion(process.cwd(), ...)` returned `BUILDSENTINEL_WORKER_PROBE_OK` using the machine's normal Tirion profile. Its first attempt failed because Windows denied creation of Tirion's AppContainer workspace at `%LOCALAPPDATA%\Packages\sandbox.{...}\AC\Tirion\workspaces`; retrying with access to that exact directory succeeded. This is a host/Tirion workspace permission prerequisite, not a fake provider response. The probe task asked not to modify files.
- **Omega model/auth inspection:** the live worker integration is `src/omega.ts`, which calls `createProviderFromModel(model)` from Omega Core 1.4.2. The installed provider factory maps `openai:` to `https://api.openai.com/v1` with `OPENAI_API_KEY`. Its public factory contract accepts an API key or provider environment source; the inspected OpenAI route offers no `openai-codex`, ChatGPT OAuth, or Tirion-profile auth branch. Thus Tirion's successful `openai_codex` / `chatgpt` / `gpt-6-luna` auth does **not** authenticate Omega's independent OpenAI API request. No OAuth adapter is claimed or fabricated.
- Tests using Omega's `EchoModelProvider` are simulations only, not real provider calls.

## Next local commands

From `agents/` in PowerShell:

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run check:scaffold
npm.cmd run validate
npm.cmd run workflow:validate
npm.cmd run framework
omega.cmd eval --spec omega.agent.json --suite omega.eval.json --json
omega.cmd simulate --spec omega.agent.json --scenario omega.simulation.json --json
```

The eval and simulation results above use `echo`; they are simulations only. A genuine Omega model probe must use an Omega-supported provider credential and the actual BuildSentinel model route. Do not count these checks as a live provider probe. The Tirion worker probe already ran; rerun only if the Windows Tirion workspace permissions/profile change.

## External prerequisites and limits

- Set up a model credential supported by Omega Core's `openai:` route (`OPENAI_API_KEY`), or adopt an explicitly supported Omega provider/auth integration; current Tirion ChatGPT OAuth alone is insufficient.
- Confirm the GitHub repository, required read/write GitHub App installation credentials and required checks, and SonarQube Cloud credentials/settings outside this task. No GitHub/Sonar settings or credentials were changed here.
- Windows Tirion worker needs its AppContainer workspace directory writable to the normal user. The local probe succeeded after the specific path was allowed.
- This readiness task did not publish, push, create a PR/credential, alter external settings, or start the six-hour run.

## Local validation results

- `npm.cmd run typecheck` — passed.
- `npm.cmd test` — passed: 13 tests, including bounded local tool behavior, persisted-deadline restart coverage, and existing durable checkpoint/duplicate-prevention tests.
- `npm.cmd run validate` — passed.
- `npm.cmd run workflow:validate` — passed.
- `npm.cmd run framework` — passed: 6 files, 0 errors, 0 warnings.
- `omega.cmd eval --spec omega.agent.json --suite omega.eval.json --json` — passed: 6/6 cases with the default `echo` provider. This is deterministic simulation, not a real model call.
- `omega.cmd simulate --spec omega.agent.json --scenario omega.simulation.json --json` — passed: 5/5 turns with the `echo` provider. This is operator rehearsal, not a real model call.
- `npm.cmd run check:scaffold` — passed with the guard unchanged after replacing the placeholder tool bodies and capability result metadata in place. `approval_request` retains `approval.mode: always`; documentation search is limited to bounded local `README.md`/`AGENTS.md` results; ticket output is a response-only draft, not saved or submitted.
- Provider environment check — `OPENAI_API_KEY` and `BUILDSENTINEL_MODEL` are not set (values were not read or displayed). No genuine Omega provider call could be performed.

The current `npm` PowerShell shim is blocked by `PSSecurityException`; use `npm.cmd` for the commands above.

## Decision

Do **not** begin the six-hour run yet. Start only after local validation passes, a genuine Omega model call succeeds with the supported auth route, and external GitHub/Sonar prerequisites are verified. The six-hour deadline must persist across restarts; deleting `agents/.omega/buildsentinel-supervisor-window.json` explicitly resets it for a deliberate new run.
