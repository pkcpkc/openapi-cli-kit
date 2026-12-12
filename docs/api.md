# API

`openapi-cli-kit`:

| Export | What |
| --- | --- |
| `buildSpec(def, profile?)`, `specText(def, profile?)` | The OpenAPI document or a focused profile |
| `runCli(spec, handlers, argv, io)` | Runs a command with injectable I/O; returns the exit code |
| `runProcess(specFile, handlers)` | Runs the process's arguments (for a launcher) |
| `writeCli(entry)`, `cliProblems(entry)` | Writes spec + skill references; lists what is out of step |
| `lintSpec(spec)` | The document's problems, by [SPEC.md](../SPEC.md) |
| `referenceText(spec)` | The commands as markdown |
| `CliError(status, message, hint?)` | A failure, by the status that maps to its exit code |
| `McpClient`, `mcpCommands(tools)`, `mcpHandlers(server)` | MCP servers as CLIs |
| `parseArgs`, `findCommand`, `commands`, `overviewHelp`, `commandHelp` | The runner's parts |

`openapi-cli-kit/serve`:

| Export | What |
| --- | --- |
| `serve(spec, handlers, opts?)` | The CLI as REST; returns `{url, port, close()}` ([guide](serve.md)) |
| `createApp(spec, handlers, opts?)` | The Hono app without a listener (for tests) |
| `pureSpec(spec)` | The document with every `x-cli-*` key stripped |
