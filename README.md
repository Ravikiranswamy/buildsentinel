# BuildSentinel

BuildSentinel is a GitHub Actions failure-response service for automated test workflows. It detects eligible failed test runs, gathers their logs, and uses an Omega diagnosis workflow to analyze the evidence. A persistent supervisor tracks work and verification; proposed repairs are checked against the test results and SonarQube quality gate before a pull request is published for human review. It does not auto-merge repairs, and missing verification evidence is treated as a failure.

## Run locally

Requirements: Node.js 22+, npm, Git, and the credentials and repository permissions required for the GitHub and model operations you enable. Install dependencies and run the checks from the `agents` package:

```sh
npm ci --prefix agents
npm run typecheck --prefix agents
npm test --prefix agents
```

To process a GitHub workflow event JSON file:

```sh
npm run process --prefix agents -- --event-file path/to/event.json
```

To run the polling supervisor, set `GITHUB_REPOSITORY`, `GH_TOKEN`, and `BUILDSENTINEL_MODEL` in the process environment, then start it with:

`GH_TOKEN` is used to read workflow logs and repository content, push an isolated repair branch, and publish the independent-review check. Give it only the required fine-grained permissions (`actions:read`, `checks:read/write`, `contents:read/write`, `pull-requests:read`); never commit or print its value. See [`agents/.env.example`](agents/.env.example) for variable names.

```sh
npm start --prefix agents
```

The supervisor runs for six hours by default; set `BUILDSENTINEL_HOURS` to change the duration. The GitHub Actions workflows are the normal hosted entry point: they run tests and typecheck on pushes and pull requests, run SonarQube Cloud analysis, and listen for eligible test failures. See [`agents/README.md`](agents/README.md) for the agent configuration and Omega commands.

## Tools and AI assistance

- **Tirion** is used as the development assistant; the CLI-based repair-worker path is present but has not passed a real worker call in the current Windows sandbox.
- **Omega** (Omega Core) provides the agent runtime and workflow structure for diagnosis and independent verification. Role specs default to `openai:gpt-4o-mini`; `BUILDSENTINEL_MODEL` overrides runtime selection. A genuine Ollama `qwen3:8b` diagnosis call has been exercised; Echo-based tests are simulations, not live model calls.
- **SonarQube Cloud** analyzes source code and enforces the configured quality gate. It is a code-quality tool, not an AI assistant.
- **GitHub Actions, GitHub API, Node.js, and TypeScript** support CI, workflow integration, and the service implementation.
- No other AI assistant or model tool is claimed here. Current readiness evidence and host-specific blockers are recorded in [`agents/READINESS.md`](agents/READINESS.md); the complete failure-to-repair path and six-hour unattended run are not yet verified.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE).
