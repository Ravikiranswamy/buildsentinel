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

To run the polling supervisor, set `GITHUB_REPOSITORY` to `owner/repository` and configure the GitHub credentials and supported Omega model provider, then start it with:

```sh
npm start --prefix agents
```

The supervisor runs for six hours by default; set `BUILDSENTINEL_HOURS` to change the duration. The GitHub Actions workflows are the normal hosted entry point: they run tests and typecheck on pushes and pull requests, run SonarQube Cloud analysis, and listen for eligible test failures. See [`agents/README.md`](agents/README.md) for the agent configuration and Omega commands.

## Tools and AI assistance

- **Tirion** is used as the development assistant and orchestration environment for this repository.
- **Omega** (Omega Core) provides the agent runtime and workflow structure for diagnosis and independent verification. The diagnosis and verification roles use the configured model provider; the repository role definitions currently name `openai:gpt-4o-mini`.
- **SonarQube Cloud** analyzes source code and enforces the configured quality gate. It is a code-quality tool, not an AI assistant.
- **GitHub Actions, GitHub API, Node.js, and TypeScript** support CI, workflow integration, and the service implementation.
- No other AI assistant or model tool is claimed here.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE).
