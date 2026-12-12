# openapi-cli-kit

**Describe a CLI as an OpenAPI 3.1 document, and get the runner, the agent skill's reference, the tests and a REST
server for free.** You write only the handlers.

| OpenAPI | CLI |
| --- | --- |
| paths (literal segments) | subcommand words: `/item/get/{id}` is `tool item get <id>` |
| path parameters | positional arguments |
| query parameters | flags: `--kebab-case`, short `-n` |
| request body | stdin |
| responses (`x-cli-exit-code`) | outcomes and exit codes |

```mermaid
flowchart LR
  S["tool.openapi.json<br/>OpenAPI 3.1 + x-cli-*"]
  W["handlers.ts<br/>(you write this)"]
  S --> R["CLI runner<br/>argv, --help, --json,<br/>exit codes"]
  W --> R
  S --> A["agent skill<br/>SKILL.md + generated<br/>commands reference"]
  S --> T["tests<br/>cliProblems()"]
  S --> H["REST API<br/>openapi-cli-kit/serve<br/>+ Swagger UI"]
  W --> H
```

Made for CLIs that **agents** call: every command takes `--json`, failures are `{error, status, hint}` with a hint
that says what to do next, and exit codes are fixed (1 usage, 2 not found, 3 conflict, 4 unavailable, 5 failed,
124 timed out). It is still OpenAPI: any 3.1 tooling reads and validates the document.

## Try it

```bash
npm install openapi-cli-kit tsx
npx ocli add imagemagick     # a ready-made CLI, code and skill copied into your project
magick-cli trim scan.png --fuzz 5 -o tight.png --json
```

## Docs

| Doc | What |
| --- | --- |
| [docs/write-a-cli.md](docs/write-a-cli.md) | Define commands, write handlers, build the document and launcher |
| [docs/library.md](docs/library.md) | The `ocli` command, ready-made CLIs, MCP servers as CLIs |
| [docs/serve.md](docs/serve.md) | Serve a CLI as REST with Swagger UI ([design](docs/serve-plan.md)) |
| [docs/api.md](docs/api.md) | The package's exports at a glance |
| [SPEC.md](SPEC.md) | The specification: `x-cli-*` extensions and conventions |
| [schema/openapi-cli-extensions.schema.json](schema/openapi-cli-extensions.schema.json) | The extensions' JSON Schema |

## Requirements

Node.js 20.19+. Library items and launchers are TypeScript run through [tsx](https://tsx.is): install it alongside.

## Contributing & license

New library items are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Code, specification and schema: [MIT](LICENSE).
